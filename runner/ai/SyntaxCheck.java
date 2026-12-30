import com.sun.source.util.JavacTask;
import java.nio.charset.StandardCharsets;
import java.util.List;
import javax.tools.Diagnostic;
import javax.tools.DiagnosticCollector;
import javax.tools.JavaFileObject;
import javax.tools.ToolProvider;

// 只解析隔离目录的候选 Java 源码，不执行注解处理器或业务代码。
class SyntaxCheck {
    public static void main(String[] args) throws Exception {
        var compiler = ToolProvider.getSystemJavaCompiler();
        var reports = new DiagnosticCollector<JavaFileObject>();
        try (var files = compiler.getStandardFileManager(reports, null, StandardCharsets.UTF_8)) {
            var task = (JavacTask) compiler.getTask(null, files, reports,
                    List.of("-proc:none"), null, files.getJavaFileObjects(args));
            task.parse();
            if (reports.getDiagnostics().stream().anyMatch(d -> d.getKind() == Diagnostic.Kind.ERROR)) {
                System.exit(1);
            }
        }
    }
}
