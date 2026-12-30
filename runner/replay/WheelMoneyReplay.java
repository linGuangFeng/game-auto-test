package com.hd.pg.appapi.business.vo.cq9game.wheelmoney;

import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.TreeSet;

/** CQ-05 的离线核心复算。使用固定输入重放真实生成器，不启动服务，不接触钱包。 */
public final class WheelMoneyReplay {
    private static final long BET = 125L;
    private static final int[] PAY = {0,500,300,200,100,80,0,0,0,0,0,50,20,10};
    private static final int[] WHEEL = {5,0,15,0,10,0,8,0,15,30,0,20,50,0,60,100,0};
    private static int target, count;
    private static long seed;
    private static final TreeSet<Integer> depths = new TreeSet<>(), triggers = new TreeSet<>();

    private static void check(boolean ok, String field) {
        if (!ok) throw new AssertionError(field + " target=" + target + " seed=" + seed);
    }

    private static void number(Map<String,Object> packet, String field, long expected) {
        Object value = packet.get(field);
        check(value instanceof Number n && n.longValue() == expected, field + " expected=" + expected + " got=" + value);
    }

    // 独立从停位展开五行窗口，核中间三行 B 和中心线计奖，不调用被测程序的 reconstruct 或 lineMultiplier。
    private static int board(Map<String,Object> packet, int[] stops, int special, int trigger) {
        int[] center = new int[3], bs = new int[3];
        List<?> rows = (List<?>)packet.get("SymbolResult");
        check(rows.size() == 5 && stops.length == 3 && special == 5, "5x3 / SpecialSymbol");
        for (int row = 0; row < 5; row++) {
            String[] symbols = new String[3];
            for (int col = 0; col < 3; col++) {
                byte[] strip = OfficialReels.BASE[col];
                check(stops[col] >= 1 && stops[col] <= strip.length, "RngData");
                int symbol = strip[Math.floorMod(stops[col] - 1 + row - 2, strip.length)];
                if (symbol == 6) symbol = special;
                if (row == 2) center[col] = symbol;
                if (row >= 1 && row <= 3 && symbol == 41) bs[col]++;
                symbols[col] = symbol == 41 ? "B" : String.valueOf(symbol);
            }
            check(String.join(",", symbols).equals(rows.get(row)), "SymbolResult row=" + row);
        }
        boolean bonus = Arrays.stream(bs).allMatch(v -> v > 0);
        check(bonus == (trigger != 0), "visible B trigger " + Arrays.toString(bs));
        if (bonus) check(Arrays.stream(bs).sum() == trigger + 2, "B count / trigger");
        int h1 = (int)Arrays.stream(center).filter(v -> v == 1).count();
        if (h1 > 0) return new int[]{0,2,5,500}[h1];
        if (center[0] == center[1] && center[1] == center[2]) return center[0] < PAY.length ? PAY[center[0]] : 0;
        return Arrays.stream(center).allMatch(v -> v >= 11 && v <= 13) ? 8 : 0;
    }

    private static void normal(NormalResultSource source, int requested, int expected, int sample) {
        target = requested;
        seed = 128000000L + target * 100L + sample;
        var result = source.generateAtOrBelow(target, new Random(seed));
        var packet = WheelMoneyCore.buildBaseResponse(seed, result.rngData(), BET, result.specialSymbol());
        number(packet, "ID", 131);
        number(packet, "GamePlaySerialNumber", seed);
        int units = board(packet, result.rngData(), result.specialSymbol(), 0);
        check(units == expected && units == result.multiplier(), "payline expected=" + expected + " calculated=" + units + " actual=" + result.multiplier());
        number(packet, "WinLineCount", units == 0 ? 0 : 1);
        number(packet, "TotalWin", units * BET);
        number(packet, "BaseWin", units * BET);
        number(packet, "NextModule", 0);
        count++;
        System.out.println("normal\t" + target + "\t" + seed + "\t" + Arrays.toString(result.rngData()) + "\t" + units + "\t" + units * BET);
    }

    private static void bonus(BonusResultSource source, int requested, int expected, int sample) {
        target = requested;
        seed = 129000000L + target * 100L + sample;
        var result = source.generateAtOrBelow(target, new Random(seed));
        var round = WheelMoneyCore.buildBonusRound(seed, BET, result);
        var steps = round.steps();
        int[] selected = result.selectedIndices();
        int trigger = result.triggerMultiplier();
        check(trigger >= 1 && trigger <= 3 && selected.length >= 1 && selected.length <= 3, "Bonus trigger / depth");
        check(steps.size() == selected.length + 4, "step count");
        var first = steps.get(0).response();
        check(board(first, result.rngData(), result.specialSymbol(), trigger) == 0, "Bonus base payline");
        number(first, "GamePlaySerialNumber", seed);
        number(first, "TotalWin", 0);
        number(first, "NextModule", 30);
        check(String.valueOf(trigger).equals(first.get("Multiple")), "Multiple");
        int[] prefix = new int[3], bounds = {0,8,14,17};
        var table = Arrays.stream(WHEEL).map(n -> n * trigger).boxed().toList();
        int units = 0;
        for (int i = 0; i < steps.size(); i++) {
            var step = steps.get(i);
            var response = step.response();
            int cmd = i == 0 ? 31 : i == 1 ? 44 : i < steps.size()-2 ? 45 : i == steps.size()-2 ? 46 : 32;
            check(step.commandId() == cmd, "command " + cmd);
            number(response, "ID", 100 + cmd);
            number(response, "ErrorCode", 0);
            if (cmd == 45) {
                int turn = i - 2, index = selected[turn];
                check(index >= bounds[turn] && index < bounds[turn+1], "wheel index");
                prefix[turn] = index;
                units = (index == 16 ? 300 : WHEEL[index]) * trigger;
                boolean done = turn + 1 == selected.length;
                check(done == (units > 0) && Boolean.valueOf(done).equals(response.get("GameComplete")), "wheel advance");
                number(response, "AccumlateWinAmt", BET * units);
            }
            if (cmd == 44 || cmd == 45) {
                var data = (Map<?,?>)response.get("udcDataSet");
                check(table.equals(data.get("SelMultiplier")), "SelMultiplier");
                check(Arrays.stream(prefix).boxed().toList().equals(data.get("PlayerSelected")), "PlayerSelected");
            }
            if (cmd == 46) number(response, "TotalWinAmt", BET * units);
        }
        check(units == expected && units == result.multiplier() && units == round.multiplier() && BET * units == round.totalWin(),
                "Bonus expected=" + expected + " calculated=" + units + " actual=" + result.multiplier());
        depths.add(selected.length);
        triggers.add(trigger);
        count++;
        System.out.println("bonus\t" + target + "\t" + seed + "\t" + Arrays.toString(result.rngData()) + "\t" + units + "\t" + units * BET + "\t" + trigger + "\t" + Arrays.toString(selected));
    }

    private static void run(String id, Runnable body) {
        count = 0;
        try {
            body.run();
            System.out.println("RESULT\t" + id + "\tPASS\t" + count + "\t" + (id.equals("BONUS") ? "轮数 " + depths + "，触发倍数 " + triggers : ""));
        } catch (RuntimeException | AssertionError failure) {
            System.out.println("RESULT\t" + id + "\tFAIL\t" + count + "\t" + failure);
        }
    }

    public static void main(String[] args) {
        var source = new NormalResultSource(5, new int[]{100,100,100,100,100,100,100,100,100,20});
        run("ZERO", () -> {
            for (int i = 0; i < 16; i++) normal(source, 0, 0, i);
        });
        run("NORMAL", () -> {
            for (int units : new int[]{2,5,8,10,20,50,80,100,200,300,500})
                for (int i = 0; i < 8; i++) normal(source, units, units, i);
            normal(source, 1, 0, 0);
            normal(source, 9, 8, 0);
            normal(source, 499, 300, 0);
        });
        var wheel = new BonusResultSource(source, new int[][]{{100,100,100,100,20},{100,100,100,100,20},{100,100,20}}, new int[]{100,100,100});
        run("BONUS", () -> {
            var targets = new TreeSet<Integer>();
            for (int unit : WHEEL) if (unit > 0) for (int m = 1; m <= 3; m++) targets.add(unit * m);
            targets.addAll(List.of(300,600,900));
            for (int n : targets) for (int i = 0; i < 8; i++) bonus(wheel, n, n, i);
            bonus(wheel, 7, 5, 0);
            check(depths.size() == 3 && triggers.size() == 3, "wheel coverage");
        });
        run("NO-TARGET", () -> {
            for (int n : new int[]{0,4}) {
                try {
                    wheel.generateAtOrBelow(n, new Random(n));
                    throw new AssertionError("Bonus accepted target=" + n);
                } catch (IllegalArgumentException expected) {
                    count++;
                    System.out.println("rejected\t" + n);
                }
            }
        });
    }
}
