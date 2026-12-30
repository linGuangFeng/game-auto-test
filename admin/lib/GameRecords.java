import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import java.io.InputStreamReader;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Properties;
import java.util.StringJoiner;

// 管理页独立只读查询。玩家条件从标准输入传入，数据库凭据只在本进程使用。
class GameRecords {
    private static final int PAGE_SIZE = 20;
    private static final int TABLE_BATCH = 32;
    private static final String TABLE = "t_player_game_record";
    private static final String COLUMNS = "id,game_id,term,create_time,start_time,bet_amount,award_amount,"
            + "tax_amount,balance,reward_grade,status,OCTET_LENGTH(ext) ext_bytes,OCTET_LENGTH(vote_logs) vote_logs_bytes";

    record Key(String id, String createTime) {
        LocalDateTime time() { return LocalDateTime.parse(createTime); }
    }
    record Query(String playerId, String playerCode, String gameId, Key before, Key record, String field) {}
    record Player(long id, long operatorId, String code, String currency, boolean daily) {}
    record Entry(String id, String gameId, String term, String createTime, String startTime, String betAmount,
                 String awardAmount, String taxAmount, String balance, Integer rewardGrade, Integer status,
                 long extBytes, long voteLogsBytes) {}
    record Page(String playerId, String playerCode, String currency, List<Entry> records, boolean hasMore) {}

    private static PreparedStatement prepare(Connection db, String sql) throws SQLException {
        var query = db.prepareStatement(sql);
        query.setQueryTimeout(8);
        return query;
    }

    private static Player player(Connection db, Query input) throws SQLException {
        boolean byId = input.playerId != null;
        try (var query = prepare(db, "SELECT p.id,p.operator_id,p.player_code,p.currency,o.game_record_special_submeter_flag"
                + " FROM t_player p JOIN t_operator_info o ON o.id=p.operator_id WHERE "
                + (byId ? "p.id=?" : "p.player_code=?") + " LIMIT 1")) {
            if (byId) query.setLong(1, Long.parseLong(input.playerId));
            else query.setString(1, input.playerCode);
            try (var rows = query.executeQuery()) {
                return rows.next() ? new Player(rows.getLong(1), rows.getLong(2), rows.getString(3),
                        rows.getString(4), rows.getInt(5) == 1) : null;
            }
        }
    }

    // 与 SubmeterUtil 一致，特殊商户按创建日期分表。按天从新到旧读满一页即停。
    private static List<String> tables(Connection db, String schema, Player player, Query input) throws SQLException {
        if (!player.daily) return List.of(TABLE + String.format(Locale.ROOT, "_%04d", player.id % 1000));
        String prefix = TABLE + "_oi" + player.operatorId + "_";
        Key key = input.record != null ? input.record : input.before;
        String last = key == null ? null : prefix + key.time().format(DateTimeFormatter.BASIC_ISO_DATE);
        if (input.record != null) return List.of(last);
        var tables = new ArrayList<String>();
        try (var query = prepare(db, "SELECT table_name FROM information_schema.tables WHERE table_schema=?"
                + " AND table_name LIKE ? ORDER BY table_name DESC")) {
            query.setString(1, schema);
            query.setString(2, prefix + "%");
            try (var rows = query.executeQuery()) {
                while (rows.next()) {
                    String name = rows.getString(1);
                    if (name.matches(prefix + "[0-9]{8}") && (last == null || name.compareTo(last) <= 0)) tables.add(name);
                }
            }
        }
        return tables;
    }

    private static String amount(ResultSet row, String column) throws SQLException {
        var value = row.getBigDecimal(column);
        return value == null ? null : value.movePointLeft(3).toPlainString();
    }

    private static Entry entry(ResultSet row) throws SQLException {
        return new Entry(row.getString("id"), row.getString("game_id"), row.getString("term"),
                row.getObject("create_time", LocalDateTime.class).format(DateTimeFormatter.ISO_LOCAL_DATE_TIME),
                row.getString("start_time"), amount(row, "bet_amount"), amount(row, "award_amount"),
                amount(row, "tax_amount"), amount(row, "balance"), row.getObject("reward_grade", Integer.class),
                row.getObject("status", Integer.class), row.getLong("ext_bytes"), row.getLong("vote_logs_bytes"));
    }

    private static int bind(PreparedStatement query, int i, Player player, Query input) throws SQLException {
        query.setLong(i++, player.operatorId);
        query.setLong(i++, player.id);
        if (input.gameId != null) query.setLong(i++, Long.parseLong(input.gameId));
        if (input.record != null) {
            query.setLong(i++, Long.parseLong(input.record.id));
            query.setObject(i++, input.record.time());
        } else if (input.before != null) {
            var time = input.before.time();
            query.setObject(i++, time);
            query.setObject(i++, time);
            query.setLong(i++, Long.parseLong(input.before.id));
        }
        return i;
    }

    private static Object read(Connection db, String schema, Query input) throws SQLException {
        var player = player(db, input);
        if (player == null) return Map.of("status", 404, "error", "所选环境中未找到该玩家");
        var records = new ArrayList<Entry>();
        boolean detail = input.record != null;
        String columns = detail ? ("ext".equals(input.field) ? "ext" : "vote_logs") : COLUMNS;
        String conditions = " WHERE operator_id=? AND player_id=?" + (input.gameId == null ? "" : " AND game_id=?");
        if (detail) conditions += " AND id=? AND create_time=?";
        else if (input.before != null) conditions += " AND (create_time<? OR (create_time=? AND id<?))";
        List<String> names = tables(db, schema, player, input);
        // 日表较多时分批合并，每张表和整批都只取本页所需的最新记录，额外一条判断是否有下一页。
        for (int start = 0; start < names.size(); start += TABLE_BATCH) {
            var batch = names.subList(start, Math.min(start + TABLE_BATCH, names.size()));
            String limit = detail ? "" : " ORDER BY create_time DESC,id DESC LIMIT " + (PAGE_SIZE + 1 - records.size());
            var sql = new StringJoiner(" UNION ALL ");
            for (String table : batch) {
                String part = "SELECT " + columns + " FROM " + schema + "." + table + conditions + limit;
                sql.add(batch.size() == 1 ? part : "(" + part + ")");
            }
            try (var query = prepare(db, sql.toString() + (batch.size() == 1 ? "" : limit))) {
                int i = 1;
                for (int j = 0; j < batch.size(); j++) i = bind(query, i, player, input);
                try (var rows = query.executeQuery()) {
                    if (detail) {
                        if (!rows.next()) return Map.of("status", 404, "error", "未找到该条游戏记录");
                        String content = rows.getString(1);
                        return Map.of("content", content == null ? "" : content);
                    }
                    while (rows.next()) records.add(entry(rows));
                }
            }
            if (records.size() > PAGE_SIZE) break;
        }
        boolean more = records.size() > PAGE_SIZE;
        if (more) records.removeLast();
        return new Page(Long.toString(player.id), player.code, player.currency, records, more);
    }

    private static Object execute(boolean local, Path profile, Query input) throws Exception {
        var settings = new Properties();
        String filename = local ? "application-dev.properties" : "application-innertest.properties";
        if (!profile.isAbsolute() || !profile.endsWith(filename)) throw new IllegalArgumentException();
        try (var stream = Files.newInputStream(profile)) {
            settings.load(stream);
        }
        String schema = settings.getProperty("submeter_db_name", "");
        String prefix = "spring.datasource-main.";
        String configured = settings.getProperty(prefix + "url", "");
        if (!schema.matches("[A-Za-z0-9_]+") || !configured.startsWith("jdbc:mysql://")) throw new IllegalArgumentException();
        URI uri = URI.create(configured.substring(5));
        if (!"/pg_game".equals(uri.getPath())) throw new IllegalArgumentException();
        // 内测走管理机已有的数据库转发，两个环境均只连接本机端口。
        String url = "jdbc:mysql://127.0.0.1:" + (local ? 3306 : 8306) + "/pg_game"
                + (uri.getRawQuery() == null ? "" : "?" + uri.getRawQuery());
        DriverManager.setLoginTimeout(6);
        try (Connection db = DriverManager.getConnection(url, settings.getProperty(prefix + "username"),
                settings.getProperty(prefix + "password"))) {
            db.setReadOnly(true);
            db.setAutoCommit(false);
            try {
                return read(db, schema, input);
            } finally {
                db.rollback();
            }
        }
    }

    public static void main(String[] args) throws Exception {
        Gson gson = new GsonBuilder().disableHtmlEscaping().create();
        boolean local = "local".equals(args[0]);
        Object result;
        try {
            Query input = gson.fromJson(new InputStreamReader(System.in, StandardCharsets.UTF_8), Query.class);
            result = execute(local, Path.of(args[1]), input);
        } catch (DateTimeParseException e) {
            result = Map.of("status", 400, "error", "记录时间无效");
        } catch (SQLException e) {
            result = Map.of("status", 503, "error", local ? "本地游戏记录查询失败，请检查开发数据库和分表"
                    : "线上内测查询失败，请检查本机 8306 转发、内测配置和分表");
        } catch (Exception e) {
            result = Map.of("status", 503, "error", "游戏记录查询失败，请核对所选环境的数据库配置");
        }
        System.out.write(gson.toJson(result).getBytes(StandardCharsets.UTF_8));
        System.out.flush();
    }
}
