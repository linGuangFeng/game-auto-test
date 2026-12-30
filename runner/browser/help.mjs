import { setTimeout as delay } from 'node:timers/promises';
import { click, verifyPoint } from './screen.mjs';
import { TaskError } from '../ai/codex.mjs';

// 规则正文有时先显示，图标请求到截图期间才发出。待资源稳定后取图，并核对截图期间是否又开始加载。
export async function helpFrame(network, take, stop) {
  const until = Date.now() + 20000;
  do {
    const revision = network.visualChanges;
    await delay(800);
    if (stop()) break;
    if (network.loadingVisuals || network.visualChanges !== revision) continue;
    const frame = await take('after', false);
    if (network.visualChanges === revision && !network.loadingVisuals) return frame;
  } while (Date.now() < until);
  return take('after', false);
}

// 仅使用截图已有的 128×80 脱敏灰度缩略图。正文之外的时钟、背景动画不计作进度。
// 在滚轮中心附近寻找唯一的向上平移。无纹理、重复图案、过滚或画面切换都交回模型。
export function textShift(a, b, { x, helpTop, helpBottom }) {
  const top = Math.ceil(helpTop / 10) + 2, end = Math.floor(helpBottom / 10) - 2;
  const left = Math.max(0, Math.round(x / 10) - 14), right = Math.min(128, Math.round(x / 10) + 14);
  const scores = [];
  for (let dy = 0; dy <= Math.ceil((helpBottom - helpTop) / 20); dy++) {
    let diff = 0, area = 0;
    for (let row = top; row < end - dy; row++) {
      for (let col = left; col < right; col++) {
        const at = row * 128 + col;
        diff += Math.abs(a.pixels[at + dy * 128] - b.pixels[at]);
        area++;
      }
    }
    scores.push({ dy, error: diff / area });
  }
  const baseline = scores[0]?.error;
  const [best, next] = scores.sort((p, q) => p.error - q.error);
  if (!best?.dy || baseline < 2 || best.error > baseline * 0.65 || next.error <= best.error * 1.1) return 0;
  return best.dy * 10;
}

// 每批交给模型的正文截图保留重叠。位移不确定时立即保留末图并交回模型。
// 全部原图仍用于本步证据，每次只向重新核实的规则区域发送滚轮。
export async function scrollHelp(page, view, frames, take, stop) {
  if (view.action !== 'HELP_SCROLL' || view.state !== 'help') return;
  let prior = frames[0], moved = 0, samples = 0;
  while (!stop()) {
    const current = frames.at(-1);
    if (current.invalid || current.incomplete || current.blank) return;
    const shift = textShift(prior, current, view);
    if (!shift) return;
    moved += shift;
    if (moved >= (view.helpBottom - view.helpTop) / 3) {
      current.helpSample = true;
      moved = 0;
      if (++samples === 5) return;
    }
    const fresh = await take('verify', false);
    try {
      await verifyPoint(page, current, fresh, view);
    } catch (error) {
      if (error instanceof TaskError) return;
      throw error;
    }
    if (stop()) return;
    await click(page, view);
    await delay(850);
    prior = current;
    frames.push(await take('scroll'));
  }
}
