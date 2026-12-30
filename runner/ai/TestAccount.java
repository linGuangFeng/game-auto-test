import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.Locale;
import java.util.Properties;

// 本地 CQ9 自动玩家查商户。三家原局核账仅查原商户、玩家和已结注单。
class TestAccount {
    private static class Blocked extends Exception {
        Blocked(String reason) {
            super(reason);
        }
    }

    private static void check(boolean ok, String reason) throws Blocked {
        if (!ok) throw new Blocked(reason);
    }

    private static void checkDatabase(String url) throws Exception {
        String reason = "只允许连接本机 pg_game 数据库。";
        check(url != null && url.startsWith("jdbc:mysql://"), reason);
        URI db = URI.create(url.substring(5));
        String host = db.getHost();
        check(host != null && db.getRawUserInfo() == null && db.getRawFragment() == null
                && "/pg_game".equals(db.getRawPath()) && (db.getPort() == 3306 || db.getPort() == -1), reason);
        check("localhost".equalsIgnoreCase(host) || host.matches("[0-9.]+|\\[[0-9A-Fa-f:.]+\\]"), reason);
        for (InetAddress address : InetAddress.getAllByName(host)) {
            check(address.isLoopbackAddress() || NetworkInterface.getByInetAddress(address) != null, reason);
        }
    }

    private static void checkCallback(String address, String action, long operatorId, boolean inner) throws Blocked {
        String reason = "单一钱包回调与本环境测试商户不匹配。";
        check(address != null, reason);
        URI uri = URI.create(address);
        String host = uri.getHost();
        boolean target = inner
                ? "https".equals(uri.getScheme()) && "api.pgf-nm2nd.com".equals(host) && uri.getPort() == -1
                : "http".equals(uri.getScheme()) && ("localhost".equals(host) || "127.0.0.1".equals(host)
                    || "[::1]".equals(host)) && uri.getPort() == 8090;
        check(target && uri.getRawUserInfo() == null
                && uri.getRawFragment() == null && uri.getRawPath().matches("/test/" + action + "/" + operatorId + "/[0-9]+")
                && uri.getRawQuery() != null && uri.getRawQuery().matches("failProb=[0-9]+(?:\\.[0-9]+)?(?:&rtp=[0-9]+(?:\\.[0-9]+)?)?"), reason);
    }

    private static String currency(Connection db, String country) throws SQLException, Blocked {
        check(country != null && !country.isBlank(), "未配置商户国家码。");
        String code = country.toUpperCase(Locale.ROOT);
        try (var query = db.prepareStatement("SELECT currency_code FROM t_cfg_country WHERE country_code=?")) {
            query.setQueryTimeout(5);
            while (true) {
                query.setString(1, code);
                try (var rows = query.executeQuery()) {
                    if (rows.next()) {
                        String value = rows.getString(1);
                        check(!rows.next() && value != null, "商户币种缺失或不唯一。");
                        String currency = value.substring(value.lastIndexOf('_') + 1);
                        check(currency.matches("[A-Za-z0-9]+"), "商户币种无效。");
                        return currency;
                    }
                }
                // 与 Cq9Currency.resolve 一致，仅完整国家码无记录时才查基础码。
                String base = code.replaceFirst("[0-9]+$", "");
                check(!base.isEmpty() && !base.equals(code), "未找到商户国家的币种配置。");
                code = base;
            }
        }
    }

    private static String lookup(Connection db, String token, boolean inner) throws Exception {
        try (var query = db.prepareStatement("SELECT id,country_code,wallet_type,status,callback_balance_get,"
                + "callback_balance_incr FROM t_operator_info WHERE operator_token=?")) {
            query.setQueryTimeout(5);
            query.setString(1, token);
            try (var rows = query.executeQuery()) {
                check(rows.next() && rows.getInt("status") == 1, "测试商户不存在或未启用。");
                String country = rows.getString("country_code");
                String balance = "", incr = "";
                switch (rows.getInt("wallet_type")) {
                    case 1 -> {
                        balance = rows.getString("callback_balance_get");
                        long operatorId = rows.getLong("id");
                        checkCallback(balance, "getBalance", operatorId, inner);
                        incr = rows.getString("callback_balance_incr");
                        checkCallback(incr, "incrBalance", operatorId, inner);
                    }
                    case 2 -> { /* 转账钱包使用平台余额接口。 */ }
                    default -> throw new Blocked("测试商户钱包类型未识别。");
                }
                check(!rows.next(), "测试商户不唯一。");
                return "{\"currency\":\"" + currency(db, country) + "\",\"balanceUrl\":\"" + balance
                        + "\",\"incrUrl\":\"" + incr + "\"}";
            }
        }
    }

    // 只认本玩家自点击起唯一的一笔已结算记录，不能以钱包余额单独推断下注成功。
    private static String receipt(Connection db, Properties settings, String token, String[] args) throws Exception {
        long player = Long.parseLong(args[0]);
        long game = Long.parseLong(args[1]);
        long operator, wallet;
        boolean special;
        try (var query = db.prepareStatement("SELECT o.id,o.game_record_special_submeter_flag,pe.balance"
                + " FROM t_operator_info o JOIN t_player p ON p.operator_id=o.id JOIN t_player_ext pe ON pe.player_id=p.id"
                + " WHERE o.operator_token=? AND o.status=1 AND p.user_id=? AND p.id=?")) {
            query.setQueryTimeout(5);
            query.setString(1, token);
            query.setString(2, System.getenv("GAME_TEST_PLAYER"));
            query.setLong(3, player);
            try (var rows = query.executeQuery()) {
                check(rows.next(), "商户和原局玩家不匹配。");
                operator = rows.getLong(1);
                special = rows.getInt(2) == 1;
                wallet = rows.getLong(3);
                check(!rows.wasNull() && !rows.next(), "玩家钱包未确认。");
            }
        }
        String schema = settings.getProperty("submeter_db_name", "");
        check(schema.matches("[A-Za-z0-9_]+"), "未找到原环境注单库。");
        var zone = ZoneOffset.ofHours(-3);
        var start = Instant.ofEpochMilli(Long.parseLong(args[2])).atOffset(zone).toLocalDateTime().truncatedTo(ChronoUnit.SECONDS);
        var end = Instant.now().atOffset(zone).toLocalDateTime().truncatedTo(ChronoUnit.SECONDS).plusSeconds(1);
        String result = null;
        for (var day = start.toLocalDate(); !day.isAfter(end.toLocalDate()); day = day.plusDays(1)) {
            String suffix = special ? "_oi" + operator + "_" + day.format(DateTimeFormatter.BASIC_ISO_DATE)
                    : String.format(Locale.ROOT, "_%04d", player % 1000);
            try (var query = db.prepareStatement("SELECT game_id,status,bet_amount,award_amount,tax_amount,balance,term"
                    + " FROM `" + schema + "`.`t_player_game_record" + suffix + "`"
                    + " WHERE operator_id=? AND player_id=? AND start_time>=? AND start_time<? LIMIT 2")) {
                query.setQueryTimeout(5);
                query.setLong(1, operator);
                query.setLong(2, player);
                query.setObject(3, start);
                query.setObject(4, end);
                try (var rows = query.executeQuery()) {
                    if (rows.next()) {
                        int status = rows.getInt(2);
                        check(result == null && rows.getLong(1) == game && (status == 3 || status == -3),
                                "原局未结算或存在其他注单。");
                        for (int i = 3; i <= 6; i++) check(rows.getObject(i) != null, "原局金额不完整。");
                        check(rows.getLong(6) == wallet, "注单余额和玩家钱包不一致。");
                        String term = rows.getString(7);
                        int split = term.lastIndexOf('_');
                        String round = split < 0 ? term : term.substring(0, split);
                        check(round.matches(player + "-[0-9]{1,20}"), "原局编号与玩家不符。");
                        result = "{\"round\":\"" + round + "\",\"bet\":" + rows.getLong(3) + ",\"award\":" + rows.getLong(4)
                                + ",\"tax\":" + rows.getLong(5) + ",\"balance\":" + wallet + "}";
                        check(!rows.next(), "存在多笔注单，无法唯一确认原局。");
                    }
                }
            }
            if (!special) break;
        }
        check(result != null, "未查到对应的已结算注单。");
        return result;
    }

    private interface Reader<T> {
        T read(Connection db, Properties settings) throws Exception;
    }

    private static <T> T withDatabase(boolean inner, Reader<T> reader) throws Exception {
        String profile = System.getenv(inner ? "GAME_TEST_INNERTEST_PROFILE" : "GAME_TEST_LOCAL_DEV_PROFILE");
        check(profile != null && Path.of(profile).isAbsolute()
                && Path.of(profile).endsWith(inner ? "application-innertest.properties" : "application-dev.properties"),
                "未找到对应环境的配置文件。");
        var settings = new Properties();
        try (var input = Files.newInputStream(Path.of(profile))) {
            settings.load(input);
        }
        String prefix = "spring.datasource-main.";
        String url = settings.getProperty(prefix + "url");
        if (inner) {
            // 与管理页游戏记录查询共用本机已建立的 8306 转发，禁止直连远端。
            check(url != null && url.startsWith("jdbc:mysql://"), "内测数据库配置不符。");
            URI uri = URI.create(url.substring(5));
            check("/pg_game".equals(uri.getPath()), "内测数据库配置不符。");
            url = "jdbc:mysql://127.0.0.1:8306/pg_game" + (uri.getRawQuery() == null ? "" : "?" + uri.getRawQuery());
        } else {
            checkDatabase(url);
        }
        DriverManager.setLoginTimeout(6);
        try (Connection db = DriverManager.getConnection(url, settings.getProperty(prefix + "username"),
                settings.getProperty(prefix + "password"))) {
            db.setReadOnly(true);
            db.setAutoCommit(false);
            try {
                return reader.read(db, settings);
            } finally {
                db.rollback();
            }
        }
    }

    // 运行机选择已使用过的测试商户。只认原玩家池绑定的身份，以及两个环境中同一测试商户。
    // 仅注入管理服务的进程环境，不经命令行、输出、管理接口和任务文件传递。
    private static void startAdmin(boolean checkOnly) throws Exception {
        long id = Long.parseLong(System.getenv("GAME_TEST_MANAGED_ID"));
        String operator = withDatabase(false, (db, settings) -> {
            try (var q = db.prepareStatement("SELECT operator_token,country_code FROM t_operator_info WHERE id=? AND status=1")) {
                q.setQueryTimeout(5);
                q.setLong(1, id);
                try (var rows = q.executeQuery()) {
                    check(rows.next(), "未找到本机已启用的测试商户。");
                    String value = rows.getString(1);
                    String code = currency(db, rows.getString(2));
                    String key = "[\"" + value + "\",\"" + code.toUpperCase(Locale.ROOT) + "\"]";
                    String pool = java.util.HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256")
                            .digest(key.getBytes(java.nio.charset.StandardCharsets.UTF_8)));
                    check(Files.isDirectory(Path.of(System.getenv("LOCALAPPDATA"), "GameAutoTest", "players", pool)),
                            "未匹配本机既有专用测试玩家池。");
                    lookup(db, value, false);
                    return value;
                }
            }
        });
        String currencyCode = withDatabase(true, (db, settings) -> {
            lookup(db, operator, true);
            try (var q = db.prepareStatement("SELECT country_code FROM t_operator_info WHERE id=? AND operator_token=? AND status=1")) {
                q.setQueryTimeout(5);
                q.setLong(1, id);
                q.setString(2, operator);
                try (var rows = q.executeQuery()) {
                    check(rows.next(), "内测与原专用测试商户不一致。");
                    return currency(db, rows.getString(1));
                }
            }
        });
        if (checkOnly) {
            System.out.println("READY " + currencyCode);
            return;
        }
        var admin = new ProcessBuilder("node.exe", Path.of("admin", "server.mjs").toAbsolutePath().toString());
        var env = admin.environment();
        env.put("GAME_TEST_OPERATOR_TOKEN", operator);
        env.putIfAbsent("GAME_TEST_LOCAL_OPERATOR_TOKEN", operator);
        env.put("GAME_TEST_CURRENCY", currencyCode);
        env.put("GAME_TEST_MANAGED_WALLET", "1");
        var service = admin.inheritIO().start();
        System.out.println("PID " + service.pid());
        System.exit(service.waitFor());
    }

    public static void main(String[] args) {
        try {
            if (args.length == 1 && ("start-admin".equals(args[0]) || "check-admin".equals(args[0]))) {
                startAdmin("check-admin".equals(args[0]));
                return;
            }
            String token = System.getenv("GAME_TEST_OPERATOR_TOKEN");
            check(token != null && !token.isBlank(), "未配置测试商户。");
            boolean inner = args.length > 0 && "innertest".equals(args[args.length - 1]);
            String data = withDatabase(inner, (db, settings) -> args.length <= 1
                    ? lookup(db, token, inner) : receipt(db, settings, token, args));
            System.out.println(data);
            return;
        } catch (Blocked e) {
            System.err.println(e.getMessage());
        } catch (SQLException e) {
            System.err.println("原环境查询失败，请核对 JDBC 驱动、数据库和分表。");
        } catch (Exception e) {
            System.err.println("无法读取对应环境的商户配置。");
        }
        System.exit(1);
    }
}
