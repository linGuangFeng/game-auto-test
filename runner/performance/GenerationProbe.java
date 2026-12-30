import java.io.PrintWriter;
import java.lang.management.ManagementFactory;
import java.nio.charset.StandardCharsets;
import java.util.Random;
import java.util.function.ToIntFunction;

/** 单进程、单线程的生成入口采样。每个场景独立预热，不将打印、显式回收或编译计入耗时。 */
public final class GenerationProbe {
    interface Source<T> {
        T generate(int target, Random random);
    }

    private static final int WARMUP = 24, BATCHES = 6, SIZE = 16;
    private static final Runtime VM = Runtime.getRuntime();
    private static final com.sun.management.ThreadMXBean ALLOC =
        ManagementFactory.getThreadMXBean() instanceof com.sun.management.ThreadMXBean bean
            && bean.isThreadAllocatedMemorySupported() && bean.isThreadAllocatedMemoryEnabled() ? bean : null;
    private static PrintWriter out;

    private static long allocated() {
        return ALLOC == null ? -1 : ALLOC.getCurrentThreadAllocatedBytes();
    }

    private static long heap() {
        return VM.totalMemory() - VM.freeMemory();
    }

    private static long collections() {
        long count = 0;
        for (var gc : ManagementFactory.getGarbageCollectorMXBeans()) count += Math.max(0, gc.getCollectionCount());
        return count;
    }

    static <T> void measure(String mode, int target, Source<T> source, ToIntFunction<T> evaluate) {
        long seed = 20261229L + target * 1000L;
        try {
            for (int i = 0; i < WARMUP; i++) {
                evaluate.applyAsInt(source.generate(target, new Random(seed - i - 1)));
            }
            long[] generated = new long[SIZE], evaluated = new long[SIZE];
            int[] units = new int[SIZE];
            for (int batch = 0; batch < BATCHES; batch++) {
                long gc = collections(), before = allocated();
                for (int i = 0; i < SIZE; i++) {
                    Random random = new Random(seed + batch * SIZE + i);
                    long start = System.nanoTime();
                    T fact = source.generate(target, random);
                    long middle = System.nanoTime();
                    units[i] = evaluate.applyAsInt(fact);
                    long end = System.nanoTime();
                    generated[i] = middle - start;
                    evaluated[i] = end - middle;
                }
                long bytes = before < 0 ? -1 : allocated() - before;
                long used = heap(), measuredGc = collections() - gc;
                // 只向隔离 JVM 请求回收，记录计数是否变化。回收请求可能未生效。
                long previous = collections();
                System.gc();
                long after = heap();
                boolean collected = collections() > previous;
                for (int i = 0; i < SIZE; i++) {
                    out.println("ROUND\t" + mode + "\t" + batch + "\t" + (seed + batch * SIZE + i) + "\t" + target +
                        "\t" + units[i] + "\t" + generated[i] + "\t" + evaluated[i]);
                }
                out.println("WINDOW\t" + mode + "\t" + batch + "\t" + used + "\t" + after + "\t" + collected +
                    "\t" + bytes + "\t" + measuredGc);
            }
        } catch (RuntimeException | AssertionError ex) {
            out.println("ERROR\t" + mode + "\t" + target + "\t" + ex.getClass().getSimpleName());
        }
        out.flush();
    }

    public static void main(String[] args) throws Exception {
        try (var writer = new PrintWriter("samples.tsv", StandardCharsets.UTF_8)) {
            out = writer;
            out.println("RUN\t" + WARMUP + "\t" + BATCHES + "\t" + SIZE + "\t" + Runtime.version() + "\t" + VM.maxMemory());
            Adapter.run();
            if (out.checkError()) throw new java.io.IOException("Cannot write samples.tsv");
        }
    }
}
