// 仅在独立构建目录运行。参数为封面目录，输出 thumbnails.json。构建工具需要 Playwright 和无头 Chromium。
import { createRequire } from 'node:module'
import { readFile, writeFile, mkdtemp } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const {chromium}=createRequire(import.meta.url)('playwright')
const root=resolve(process.argv[2])
const index=JSON.parse(await readFile(join(root,'index.json'),'utf8'))
const thumbs={}
const dir=await mkdtemp(resolve('chromium-'))
const browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER,downloadsPath:dir,
  args:['--disable-background-networking','--disable-sync','--no-first-run']})
try {
  const page=await browser.newPage({offline:true})
  for(const {file} of Object.values(index)) {
    const bytes=await readFile(join(root,file))
    thumbs[file]=await page.evaluate(async raw=>{
      const img=await createImageBitmap(new Blob([Uint8Array.from(atob(raw),s=>s.charCodeAt(0))]))
      const scale=Math.min(1,96/Math.max(img.width,img.height))
      const canvas=document.createElement('canvas')
      canvas.width=Math.max(1,Math.round(img.width*scale))
      canvas.height=Math.max(1,Math.round(img.height*scale))
      const ctx=canvas.getContext('2d')
      ctx.imageSmoothingQuality='high'
      ctx.drawImage(img,0,0,canvas.width,canvas.height)
      img.close()
      const url=canvas.toDataURL('image/webp',0.78)
      if(!url.startsWith('data:image/webp;')) throw Error('缺少 WebP 编码支持')
      return url.split(',')[1]
    },bytes.toString('base64'))
  }
  await writeFile('thumbnails.json',JSON.stringify(thumbs)+'\n')
  console.log('封面小图',Object.keys(thumbs).length)
} finally {
  await browser.close()
}
