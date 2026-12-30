import com.sun.source.tree.*;
import com.sun.source.util.JavacTask;
import com.sun.source.util.TreeScanner;
import com.sun.source.util.Trees;
import javax.tools.ToolProvider;
import java.nio.file.*;
import java.util.*;

/** 只在临时副本处理同时包含历史、钱包等无关依赖的工具类。保留入口及其引用的原始声明。 */
public final class ProbeSources {
    public static void main(String[] args) throws Exception {
        var compiler = ToolProvider.getSystemJavaCompiler();
        try (var files = compiler.getStandardFileManager(null, null, null)) {
            for (int i = 0; i < args.length; i += 2) {
                Path file = Path.of("src", args[i]);
                var task = (JavacTask) compiler.getTask(null, files, null, List.of("-proc:none"), null,
                        files.getJavaFileObjects(file));
                var unit = task.parse().iterator().next();
                var pos = Trees.instance(task).getSourcePositions();
                var type = (ClassTree) unit.getTypeDecls().getFirst();
                var names = new HashSet<>(List.of(args[i + 1].split(",")));
                var used = new HashSet<Tree>();
                var references = new TreeScanner<Void, Void>() {
                    @Override public Void visitIdentifier(IdentifierTree tree, Void unused) {
                        names.add(tree.getName().toString());
                        return null;
                    }
                    @Override public Void visitMemberSelect(MemberSelectTree tree, Void unused) {
                        names.add(tree.getIdentifier().toString());
                        return super.visitMemberSelect(tree, unused);
                    }
                    @Override public Void visitMemberReference(MemberReferenceTree tree, Void unused) {
                        names.add(tree.getName().toString());
                        return super.visitMemberReference(tree, unused);
                    }
                };
                int count;
                do {
                    count = names.size();
                    for (Tree member : type.getMembers()) {
                        if (member instanceof MethodTree m && m.getReturnType() != null && !names.contains(m.getName().toString())) continue;
                        if (member instanceof VariableTree v && !names.contains(v.getName().toString())) continue;
                        if (used.add(member)) references.scan(member, null);
                    }
                } while (count != names.size());
                var source = new StringBuilder(Files.readString(file));
                var remove = new ArrayList<Tree>();
                for (ImportTree imp : unit.getImports()) {
                    if (imp.getQualifiedIdentifier() instanceof MemberSelectTree item &&
                            !item.getIdentifier().contentEquals("*") && !names.contains(item.getIdentifier().toString())) remove.add(imp);
                }
                // -proc:none 不生成日志字段，addLog 自身仅使用原始 ThreadLocal。
                for (var annotation : type.getModifiers().getAnnotations()) {
                    if (annotation.getAnnotationType().toString().equals("Slf4j")) remove.add(annotation);
                }
                for (Tree member : type.getMembers()) if (!used.contains(member)) remove.add(member);
                for (Tree tree : remove.reversed()) {
                    source.delete((int) pos.getStartPosition(unit, tree), (int) pos.getEndPosition(unit, tree));
                }
                Files.copy(file, file.resolveSibling(file.getFileName() + ".original"));
                Files.writeString(file, source);
            }
        }
    }
}
