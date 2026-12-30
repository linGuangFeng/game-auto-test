import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { shouldStop } from './stop.mjs';

export class TaskError extends Error {}

export function executable() {
  const windows = process.platform === 'win32';
  // Windows 工作线程中的环境键区分大小写。
  for (const folder of (process.env.PATH || process.env.Path || '').split(delimiter)) {
    if (!isAbsolute(folder)) continue;
    const native = join(folder, windows ? 'codex.exe' : 'codex');
    if (existsSync(native)) return [native];
    if (windows) {
      const root = join(folder, 'node_modules', '@openai', 'codex');
      const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
      const bin = join(root, 'node_modules', '@openai', 'codex-win32-' + process.arch,
        'vendor', arch + '-pc-windows-msvc', 'bin', 'codex.exe');
      if (existsSync(bin)) return [bin];
      const script = join(root, 'bin', 'codex.js');
      if (existsSync(script)) return [process.execPath, script];
    }
  }
  throw new TaskError('找不到 Codex CLI，请检查管理服务进程的 PATH。');
}

// CLI 只做结构化分析。环境操作与写入由执行器根据固定规则完成。
const restrictions = [
  'shell_tool', 'unified_exec', 'unified_exec_tty', 'multi_agent', 'apps', 'plugins',
  'hooks', 'memories', 'code_mode', 'code_mode_host', 'remote_plugin', 'computer_use',
  'browser_use', 'browser_use_external', 'in_app_browser', 'image_generation',
  'view_image', 'skill_mcp_dependency_install', 'tool_suggest', 'workspace_dependencies'
].map(name => 'features.' + name + '=false').concat([
  "history.persistence='none'", 'mcp_servers={}', "web_search='disabled'",
  'allow_login_shell=false', 'check_for_update_on_startup=false'
]);

export function codexEnvironment(cwd) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(PATH|PATHEXT|HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|LOCALAPPDATA|APPDATA|PROGRAMDATA|COMSPEC|SYSTEMROOT|WINDIR|CODEX_HOME|LANG|LC_ALL|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|SSL_CERT_FILE|SSL_CERT_DIR)$/i.test(name)));
  return Object.assign(env, { TEMP: cwd, TMP: cwd, TMPDIR: cwd });
}

async function run(cwd, args, timeout, setup, interrupted) {
  const [program, ...prefix] = executable();
  const env = codexEnvironment(cwd);
  const child = spawn(program, [...prefix, '--ask-for-approval', 'never', '--sandbox', 'read-only',
    ...restrictions.flatMap(option => ['--config', option]), ...args], {
    cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
  });
  const closed = new Promise(resolve => child.once('close', resolve));
  const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let timer, stop, expectExit;
  try {
    return await new Promise((resolve, reject) => {
      const fail = (msg, network) => {
        const error = new TaskError(msg);
        if (network) error.network = true;
        reject(error);
      };
      if (interrupted) stop = setInterval(() => {
        if (interrupted()) fail('用户已中断只读分析。');
      }, 1000);
      if (timeout) timer = setTimeout(() => reject(Object.assign(new TaskError('Codex CLI 超时。'), { timedOut: true })), timeout);
      else {
        // 单次 exec 的回合已完成或输出流已关闭。仅限制退出等待，不限制模型思考或重连时长。
        expectExit = () => {
          timer ??= setTimeout(() => reject(Object.assign(new TaskError('Codex CLI 回合或输出已结束但进程未退出。'), { timedOut: true })), 60_000);
        };
        child.stdout.once('end', expectExit);
      }
      child.on('error', () => fail('Codex CLI 启动失败，请检查服务账号和安装路径。'));
      child.stdin.on('error', () => fail('Codex CLI 输入中断。'));
      const handler = setup(child.stdin, resolve, fail, expectExit);
      let size = 0;
      reader.on('line', line => {
        if (!line.trim()) return;
        size += line.length;
        if (size > 8_000_000) return fail('Codex CLI 输出超过上限。');
        try { handler.read(JSON.parse(line)); }
        catch { fail('Codex CLI 返回了无效的数据。'); }
      });
      child.once('close', code => {
        if (code === 0 && handler.finish) {
          try { handler.finish(); }
          catch { fail('Codex 未返回可解析的结构化结论。'); }
        } else fail('Codex CLI 运行失败，请核对登录态、模型、推理强度及命令版本。', handler.network);
      });
    });
  } finally {
    if (expectExit) child.stdout.off('end', expectExit);
    clearTimeout(timer);
    clearInterval(stop);
    reader.close();
    child.stdin.destroy();
    if (child.exitCode === null) child.kill();
    await closed;
  }
}

const safeId = /^[\w][\w.:/-]{0,127}$/;
export function models(cwd) {
  return run(cwd, ['app-server', '--stdio'], 35_000, (stdin, done, fail) => {
    const send = data => stdin.write(JSON.stringify(data) + '\n');
    const found = new Map();
    const cursors = new Set();
    let id = 1;
    send({ id, method: 'initialize', params: { clientInfo: { name: 'game_test', title: '游戏自测', version: '1.0' } } });
    return { read(msg) {
      if (msg.id !== id || msg.method) return;
      if (msg.error) return fail('读取 Codex 模型列表失败，请核对本机 CLI 登录态。');
      let cursor;
      if (id === 1) send({ method: 'initialized' });
      else {
        for (const item of msg.result.data) {
          const slug = item.model || item.id;
          if (item.hidden || !safeId.test(slug)) continue;
          const efforts = (item.supportedReasoningEfforts || [])
            .map(e => e.reasoningEffort ?? e).filter(e => typeof e === 'string' && safeId.test(e));
          found.set(slug, { id: slug, efforts });
        }
        cursor = msg.result.nextCursor;
        if (!cursor) return found.size ? done([...found.values()]) : fail('Codex 没有返回可用模型。');
        if (cursors.has(cursor) || cursors.size >= 30) return fail('Codex 模型目录分页异常。');
        cursors.add(cursor);
      }
      send({ id: ++id, method: 'model/list', params: { limit: 100, includeHidden: false, cursor } });
    } };
  });
}

// 只识别 CLI 错误事件中的连接故障。模型文本和原始错误均不传给巡检。
export const networkFailure = /\b(?:reconnecting|stream disconnected before completion|idle timeout waiting for SSE|error sending request for url|network (?:error|is unreachable)|connection (?:reset|refused|timed out)|dns error|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH)\b/i;

export async function selectModel(cwd, job) {
  const { model = 'gpt-6.3-astra', effort = 'ultra', action, stopFile, onActivity } = job;
  const choice = (await models(cwd)).find(m => m.id === model);
  if (!choice || !choice.efforts.includes(effort)) {
    throw new TaskError('当前 CLI 未列出所选模型或推理强度，已停止且未切换模型。');
  }
  return (prompt, schema, images = [], interrupted = () => shouldStop(job)) => {
    const output = join(cwd, 'output-schema.json');
    writeFileSync(output, JSON.stringify(schema));
    return run(cwd, ['--model', model, '--config', "model_reasoning_effort='" + effort + "'",
      'exec', '--ephemeral', '--json', '--skip-git-repo-check', '--output-schema', output,
      ...images.flatMap(file => ['--image', file]), '-'],
    action === 'inspect' ? 60_000 : 0, (stdin, done, fail, expectExit) => {
      let response, started = false, completed = false;
      stdin.end(prompt);
      return {
        network: false,
        read({ type, item, error, message }) {
          if (type === 'turn.started') started = true;
          // 禁用 Code Mode 时 CLI 会在模型回合前报告宿主已关闭，此时尚未调用工具。
          if (!started && type === 'item.completed' && item?.type === 'error' &&
              item.message?.startsWith('Code Mode is unavailable because code-mode host is disabled.')) return;
          // CLI 重连时也会报告 error，只有终态失败或进程退出才结束本次调用。
          if (type === 'error' || type === 'turn.failed' || (item?.type === 'error' && networkFailure.test(item.message))) {
            const reason = error?.message ?? item?.message ?? message;
            if (reason) this.network = networkFailure.test(reason);
            if (this.network) onActivity?.('network');
            if (type === 'turn.failed') fail('模型执行失败，没有生成验收结论。', this.network);
            return;
          }
          if (item && !['agent_message', 'reasoning', 'todo_list'].includes(item.type)) {
            return fail('模型尝试使用非授权工具，已停止。');
          }
          if (type === 'turn.started' || type === 'turn.completed' ||
              (item && ['item.started', 'item.updated', 'item.completed'].includes(type))) {
            this.network = false;
            onActivity?.('working');
          }
          if (type === 'item.completed' && item.type === 'agent_message') response = item.text;
          if (type === 'turn.completed') {
            completed = true;
            expectExit?.();
          }
        },
        finish() {
          if (!completed || !response) return fail('模型未正常完成，无法确认结果。', this.network);
          done(JSON.parse(response));
        }
      };
    }, action === 'test' && stopFile ? interrupted : undefined);
  };
}
