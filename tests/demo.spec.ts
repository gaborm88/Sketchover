// The demo of the README, and a check of the whole loop on live wikipedia.org. The agent's reply is written here;
// everything else is the real tool. The video is made from the files this leaves in test-results:
//   cd test-results/output/demo-*/ && ffmpeg -i record.webm -i save.webm -i plan.webm -i result.webm -filter_complex \
//     "concat=n=4,setpts=PTS/1.25,fps=10,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=bayer" \
//     ../../../assets/demo.gif
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, type Page } from '@playwright/test'
import { test } from './helpers.ts'
import { run } from './plan-helpers.ts'

test.use({ headless: false })

const SIZE = { width: 1280, height: 720 }
const PROMPT =
  'Redesign this like an 80s arcade in a tropical fever dream: neon, huge type, banana yellow everywhere. ' +
  'Make looking up a banana feel like hitting the jackpot. Go completely over the top.'
const REPLY = 'Insert coin! All five steps are now BANANA ARCADE: a sunset sky, a neon grid floor, a jackpot search button and a high score page for the article.'

const box = (style: string, inner = '') => `<div style="${style}">${inner}</div>`
const pill = 'border-radius:999px;font-weight:900;letter-spacing:1px;'

/** The sky, the floor, the bananas and the ticker, with a column of content in front. */
function arcade(content: string) {
  const rays = box('position:absolute;left:-200px;top:-560px;width:1680px;height:1400px;background:repeating-conic-gradient(from 0deg,rgba(255,225,53,.17) 0deg 7deg,transparent 7deg 18deg);border-radius:50%')
  const floor = box('position:absolute;left:-50%;bottom:-60px;width:200%;height:300px;transform:perspective(300px) rotateX(58deg);background:repeating-linear-gradient(90deg,#00f0ff 0 3px,transparent 3px 80px),repeating-linear-gradient(0deg,#ff2bd6 0 3px,transparent 3px 46px),#14002e')
  const bananas = [[60, 90, -25, 90], [1110, 110, 30, 110], [150, 430, 15, 70], [1050, 450, -35, 80], [330, 40, 40, 44], [900, 30, -15, 52]]
    .map(([x, y, turn, size]) => box(`position:absolute;left:${x}px;top:${y}px;font-size:${size}px;transform:rotate(${turn}deg);filter:drop-shadow(0 0 18px #ffe135)`, '🍌'))
    .join('')
  const ticker = box('position:absolute;left:-20px;top:14px;width:1340px;transform:rotate(-1.5deg);padding:7px 0;background:#ffe135;color:#2a0050;font-size:15px;font-weight:900;letter-spacing:4px;white-space:nowrap;text-align:center;box-shadow:0 0 30px #ffe135', '★ HIGH SCORE 999,999 ★ POTASSIUM OVERDRIVE ★ 1UP ★ PEEL THE POWER ★ NO SPLITS ★')
  return box('position:fixed;inset:0;z-index:2147483647;overflow:hidden;font-family:system-ui,sans-serif;background:linear-gradient(#14002e 0%,#4b0a77 40%,#ff2bd6 68%,#ff9d00 78%,#14002e 78%)',
    rays + floor + bananas + ticker + box('position:relative;display:flex;flex-direction:column;align-items:center', content))
}

/** The search page, with what was typed and suggested in that step. */
function searchScreen(typed: string, suggestions: string[]) {
  const wordmark = box('margin-top:92px;font-size:124px;line-height:1;font-weight:900;font-style:italic;color:#ffe135;-webkit-text-stroke:3px #2a0050;text-shadow:6px 6px 0 #ff2bd6,12px 12px 0 #00f0ff,0 0 50px #ffe135', 'BANANA!')
  const search = box(`margin-top:36px;width:660px;display:flex;align-items:center;gap:14px;padding:10px 10px 10px 28px;background:#14002e;border:4px solid #00f0ff;box-shadow:0 0 30px #00f0ff,inset 0 0 20px #00f0ff;color:#fff;font-size:28px;${pill}`,
    box('flex:1;text-align:left', `${typed || 'TYPE YOUR FRUIT'}<span style="color:#ffe135">▌</span>`) +
    box(`padding:14px 30px;font-size:22px;color:#2a0050;background:linear-gradient(#fff6a8,#ffe135 45%,#ff9d00);box-shadow:0 6px 0 #b34700,0 0 28px #ffe135;${pill}`, '🎰 PEEL IT!'))
  const chips = suggestions.length
    ? box('margin-top:26px;width:900px;display:flex;flex-wrap:wrap;justify-content:center;gap:12px', suggestions
        .map((text, i) => box(`padding:9px 20px;font-size:17px;color:#fff;background:${['#ff2bd6', '#7a2cff', '#ff7a00', '#00a6b8'][i % 4]};border:2px solid #fff;box-shadow:0 0 18px rgba(255,255,255,.6);transform:rotate(${i % 2 ? 2 : -2}deg);${pill}`, text))
        .join(''))
    : box(`margin-top:34px;padding:14px 34px;font-size:20px;color:#fff;background:#ff2bd6;border:3px solid #fff;box-shadow:0 0 34px #ff2bd6;transform:rotate(-2deg);${pill}`, "🕹️ I'M FEELING BANANAS")
  return arcade(wordmark + search + chips)
}

/** The article as a high score page, with its own picture and first paragraph. */
function articleScreen(picture: string, intro: string) {
  const title = box('margin-top:84px;font-size:96px;line-height:1;font-weight:900;font-style:italic;color:#ffe135;-webkit-text-stroke:3px #2a0050;text-shadow:5px 5px 0 #ff2bd6,10px 10px 0 #00f0ff', 'BANANA')
  const photo = `<img src="${picture}" alt="" style="width:330px;height:330px;object-fit:cover;border-radius:50%;border:10px solid #ffe135;box-shadow:0 0 50px #ffe135,0 0 0 18px #ff2bd6;transform:rotate(-6deg)">`
  const card = box('width:640px;padding:24px 30px;background:rgba(20,0,46,.92);border:4px solid #00f0ff;border-radius:22px;box-shadow:0 0 30px #00f0ff;color:#fff;font-size:18px;line-height:1.5',
    box('margin-bottom:8px;color:#ffe135;font-weight:900;letter-spacing:4px', '★ PLAYER 1: THE BANANA ★') + intro)
  const stats = box('display:flex;gap:16px;margin-top:34px', [['SWEETNESS', '★★★★★'], ['POTASSIUM', 'MAX'], ['PEEL POWER', '9001']]
    .map(([name, value]) => box(`padding:10px 26px;text-align:center;color:#2a0050;background:#ffe135;box-shadow:0 0 24px #ffe135;${pill}`, `${box('font-size:13px', name!)}${box('font-size:26px', value!)}`))
    .join(''))
  return arcade(title + box('display:flex;align-items:center;gap:56px;margin-top:40px', photo + card) + stats)
}

const pause = (page: Page, ms = 900) => page.waitForTimeout(ms)

async function film(page: Page, name: string) {
  await page.screencast.start({ path: test.info().outputPath(`${name}.webm`), size: SIZE })
  await page.screencast.showActions({ duration: 700, style: { title: 'display:none' } })
}

test('C35 the demo: record a search on wikipedia.org and plan it flashy', async ({ open }) => {
  test.setTimeout(180_000)
  const recorder = await open('https://www.wikipedia.org/', {
    maskInputs: false,
    config: `export default { capture: { viewport: ${JSON.stringify(SIZE)} } }`,
  })
  const { page, button, bar, project, session } = recorder

  await film(page, 'record')
  await pause(page)
  await recorder.record()
  await pause(page)
  const search = page.locator('#searchInput')
  await search.click()
  await recorder.confirmed('text field "Search Wikipedia"')
  await search.pressSequentially('banana', { delay: 200 })
  const found = page.locator('.suggestion-link')
  await expect(found.first()).toBeVisible()
  await pause(page)
  await button('Snap (Alt+Shift+S)').click()
  await recorder.confirmed('snap')
  const suggestions = (await page.locator('.suggestion-title').allInnerTexts()).slice(0, 6)
  await pause(page)
  await found.first().click()
  await expect(page.locator('#firstHeading')).toHaveText('Banana')
  await pause(page, 1500)
  // Capturing a long article takes a while, so it is not filmed.
  await page.screencast.stop()
  await expect(bar.getByRole('status')).toContainText('link', { timeout: 60_000 })
  await film(page, 'save')
  await button('Stop').click()
  await bar.getByLabel('Flow name').pressSequentially('banana', { delay: 100 })
  const planTab = session.context.waitForEvent('page')
  await button('Save and plan').click()
  const plan = await planTab
  await pause(page)
  await page.screencast.stop()

  await expect(plan.locator('.strip button')).toHaveCount(5)
  const operations = []
  const original = plan.frameLocator('iframe[title=Original]')
  for (const step of ['01', '02', '03', '04', '05']) {
    await plan.locator('.strip button', { hasText: `${step} ` }).click()
    let html: string
    if (step === '05') {
      await expect(original.locator('#firstHeading')).toHaveText('Banana')
      const picture = (await original.locator('.infobox img').first().getAttribute('src'))!
      const paragraph = await original.locator('#mw-content-text p').filter({ hasText: 'banana' }).first().innerText({ timeout: 10_000 })
      const intro = paragraph.replace(/\[[^\]]*\]/g, '').split('. ').slice(0, 3).join('. ').replaceAll('<', '&lt;')
      html = articleScreen(picture, `${intro}.`)
    } else {
      await expect(original.locator('#searchInput')).toBeAttached()
      html = searchScreen(step < '03' ? '' : 'banana', step === '03' ? suggestions : [])
    }
    const target = (await original.locator('body').getAttribute('data-dm-id'))!
    operations.push({ op: 'insert', step, target, position: 'into', component: 'BananaArcade', html })
  }
  await plan.locator('.strip button', { hasText: '01 ' }).click()
  await film(plan, 'plan')
  await pause(plan, 1500)
  const poll = run(project, ['poll', '--timeout', '60']).done
  await plan.getByLabel('Message').pressSequentially(PROMPT, { delay: 30 })
  await pause(plan)
  await plan.getByRole('button', { name: 'Send' }).click()
  expect((await poll).stdout).toContain('arcade')
  await pause(plan, 2000)
  const file = join(project, 'ops.json')
  await writeFile(file, JSON.stringify(operations))
  const replied = await run(project, ['reply', REPLY, '--ops', file]).done
  expect(replied.stderr).toBe('')
  await expect(plan.frameLocator('iframe[title=Plan]').getByText('BANANA!')).toBeVisible()
  await pause(plan, 3000)
  await plan.screencast.stop()

  await film(plan, 'result')
  await plan.locator('.views button[value=original]').click()
  await pause(plan, 1200)
  await plan.locator('.views button[value=plan]').click()
  await pause(plan, 1500)
  await plan.locator('.strip button', { hasText: '05 ' }).click()
  await pause(plan, 2000)
  await plan.locator('.views button[value=split]').click()
  await pause(plan, 2500)
  await plan.screencast.stop()
  const saved = await run(project, ['save']).done
  expect(saved.stderr).toBe('')
})
