import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);

// 目录由调用方在本轮专属工作目录下用 mkdtemp 建立。只把白名单环境变量传进子进程。
export async function isolatedJava(dir, signal) {
  const home = join(dir, 'home'), tmp = join(dir, 'tmp');
  for (const name of ['home', 'tmp', 'src', 'classes']) await mkdir(join(dir, name));
  const env = { HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: tmp, TMP: tmp, TMPDIR: tmp };
  for (const key of ['JAVA_HOME', 'PATH', 'SystemRoot', 'WINDIR', 'LANG']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const flags = ['-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-Dstderr.encoding=UTF-8', '-Djava.io.tmpdir=' + tmp, '-Duser.home=' + home,
    '-XX:-UsePerfData', '-XX:ErrorFile=' + join(dir, 'hs_err_pid%p.log'), '-Xmx192m'];
  return async (name, args) => {
    const exe = process.platform === 'win32' ? name + '.exe' : name;
    const command = env.JAVA_HOME ? join(env.JAVA_HOME, 'bin', exe) : exe;
    const options = name === 'javac' ? [...flags.map(flag => '-J' + flag), '-proc:none', '-encoding', 'UTF-8',
      '-sourcepath', 'src', '-d', 'classes'] : flags;
    const { stdout, stderr } = await execute(command, [...options, ...args], {
      cwd: dir, env, signal, windowsHide: true, timeout: 45000, maxBuffer: 1024 * 1024
    });
    if (stderr) await writeFile(join(dir, name + '.log'), stderr);
    return stdout;
  };
}
