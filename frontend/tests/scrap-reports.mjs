import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'

const origin = process.env.TEST_BASE_URL || 'http://127.0.0.1:5173'
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--no-sandbox'] })
try {
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 1000 })
  const errors = []; page.on('pageerror', err => errors.push(err.message))
  const records = Array.from({ length: 105 }, (_, i) => ({ id: i + 1, body_code: `000226${String(i).padStart(6, '0')}`, source_id: 1, spec_id: 1, zone: 'SCRAP', coding_date: '2026-10-09', manufacture_date: '2022-06-01', manufacturer: '虚构厂家' }))
  const report = { id: 1, report_no: 'JA-26-010100001', source_name: '虚构供瓶单位', date_from: '2026-10-01', date_to: '2026-10-09', report_date: '2026-10-10', quantity: 105, creator_name: '测试员', filters: {}, status: 'ACTIVE' }
  let created = false, hasReport = false, admin = true, submission, fullPages = [], downloadCount = 0, voidCount = 0, deleteCount = 0
  await page.setRequestInterception(true)
  page.on('request', request => {
    const url = new URL(request.url())
    const respond = (data, status = 200) => request.respond({ status, contentType: 'application/json', body: JSON.stringify(data) })
    if (url.pathname === '/api/auth/me') respond({ id: 1, username: 'quality', name: '测试员', is_superadmin: admin, is_active: true, permissions: ['inspection:view'] })
    else if (url.pathname === '/api/options') respond({ sources: [{ id: 1, name: '虚构供瓶单位' }], specs: [{ id: 1, name: 'YSP35.5' }] })
    else if (url.pathname === '/api/bottles') {
      const p = url.searchParams, size = Number(p.get('page_size')), next = Number(p.get('page'))
      if (size === 100) fullPages.push(next)
      const matches = p.get('zone') === 'SCRAP' && (!created || p.get('scrap_reported') !== 'false') ? records.map(b => ({ ...b, scrap_report_id: created ? 1 : null })) : []
      respond({ items: matches.slice((next - 1) * size, next * size), total: matches.length })
    } else if (url.pathname === '/api/scrap-reports' && request.method() === 'POST') {
      submission = JSON.parse(request.postData()); created = true; hasReport = true; respond(report, 201)
    } else if (url.pathname === '/api/scrap-reports') {
      const matches = hasReport && (!url.searchParams.get('status') || url.searchParams.get('status') === report.status)
      respond({ items: matches ? [report] : [], total: matches ? 1 : 0 })
    }
    else if (url.pathname === '/api/scrap-reports/1/void') { voidCount++; created = false; Object.assign(report, { status: 'VOID', voided_by_name: '测试员', voided_at: '2026-10-10T02:00:00' }); respond(report) }
    else if (url.pathname === '/api/scrap-reports/1' && request.method() === 'DELETE') { deleteCount++; hasReport = false; request.respond({ status: 204 }) }
    else if (url.pathname === '/api/scrap-reports/1/word') { downloadCount++; request.respond({ status: 200, contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', body: 'mock-word' }) }
    else if (url.pathname === '/api/scrap-reports/1') respond({ ...report, items: records.map((b, i) => ({ ...b, sequence: i + 1, spec_name: 'YSP35.5' })) })
    else if (url.pathname.startsWith('/api/')) respond({})
    else request.continue()
  })
  async function click(selector, label) {
    if (selector === '.scrap-reports button') await page.waitForFunction(() => [...document.querySelectorAll('.el-overlay, .el-loading-mask')].every(el => el.getBoundingClientRect().height === 0 || getComputedStyle(el).visibility === 'hidden'))
    await page.waitForFunction((s, l) => [...document.querySelectorAll(s)].some(el => el.textContent.trim() === l && el.getBoundingClientRect().height > 0 && getComputedStyle(el).visibility !== 'hidden'), {}, selector, label)
    for (const el of await page.$$(selector)) if (await el.isVisible() && await el.evaluate(e => e.textContent.trim()) === label) { await el.click(); return }
    throw new Error(`未找到 ${label}`)
  }
  await page.goto(`${origin}/login`)
  await page.evaluate(() => localStorage.setItem('wms_token', 'scrap-test'))
  await page.goto(`${origin}/bottle-quality`, { waitUntil: 'networkidle0' })
  await click('.el-radio-button', '报废库')
  await page.waitForFunction(() => document.querySelector('.filter-total strong')?.textContent === '105')
  await click('.filter-actions button', '出报废报告')
  await page.waitForFunction(() => document.body.textContent.includes('请选择抄码时间区间和供瓶单位'))
  await page.click('.source-filter .el-select'); await click('.el-select-dropdown__item', '虚构供瓶单位')
  for (const [placeholder, value] of [['开始日期', '2026-10-01'], ['结束日期', '2026-10-09']]) {
    const selector = `.date-filter input[placeholder="${placeholder}"]`
    await page.click(selector, { clickCount: 3 }); await page.type(selector, value); await page.keyboard.press('Tab')
  }
  await page.keyboard.press('Escape')
  await click('.filter-actions button', '查询')
  await page.waitForSelector('.el-loading-mask', { hidden: true })
  await click('.filter-actions button', '出报废报告')
  await page.waitForFunction(() => document.querySelector('.el-dialog')?.textContent.includes('共 105 只'))
  assert.deepEqual(fullPages, [1, 2])
  await click('.el-dialog button', '确认生成 105 只报废报告')
  await page.waitForFunction(() => document.querySelector('.scrap-reports')?.textContent.includes('JA-26-010100001'))
  await page.waitForFunction(() => [...document.querySelectorAll('.el-overlay')].every(el => el.getBoundingClientRect().height === 0 || getComputedStyle(el).visibility === 'hidden'))
  assert.equal(submission.expected_bottle_ids.length, 105)
  assert.equal(submission.source_id, 1)
  assert.equal(submission.date_from, '2026-10-01'); assert.equal(submission.date_to, '2026-10-09')
  await click('.scrap-reports button', '明细')
  await page.waitForSelector('.scrap-report-detail', { visible: true })
  assert.match(await page.$eval('.scrap-report-detail', el => el.innerText), /000226000104/)
  await page.click('.scrap-report-detail .el-dialog__headerbtn')
  await page.waitForSelector('.scrap-report-detail', { hidden: true })
  const downloaded = page.waitForResponse(r => r.url().endsWith('/scrap-reports/1/word'))
  await click('.scrap-reports button', '下载 Word')
  await downloaded
  assert.equal(downloadCount, 1)
  await click('.el-radio-button', '报废库')
  await page.waitForFunction(() => document.querySelector('.filter-total strong')?.textContent === '0')
  await click('.el-radio-button', '报废报告')
  await page.waitForFunction(() => document.querySelector('.scrap-reports tbody')?.textContent.includes('JA-26-010100001'))
  assert.equal(await page.$$eval('.scrap-reports button', bs => bs.filter(b => b.textContent.trim() === '彻底删除').length), 0)
  await click('.scrap-reports button', '撤销')
  await click('.el-message-box button', '取消')
  await page.waitForSelector('.el-message-box', { hidden: true })
  assert.equal(voidCount, 0)
  await click('.scrap-reports button', '撤销')
  const voided = page.waitForResponse(r => r.url().endsWith('/scrap-reports/1/void'))
  await click('.el-message-box button', '确认撤销'); assert.equal((await voided).status(), 200)
  await page.waitForFunction(() => document.querySelector('.scrap-reports tbody')?.textContent.includes('已撤销'))
  assert.equal(voidCount, 1)
  assert.equal(await page.$$eval('.scrap-reports button', bs => bs.filter(b => ['撤销', '下载 Word'].includes(b.textContent.trim())).length), 0)
  await click('.scrap-reports button', '明细')
  await page.waitForSelector('.scrap-report-detail', { visible: true })
  assert.match(await page.$eval('.scrap-report-detail', el => el.innerText), /历史明细/)
  assert.match(await page.$eval('.scrap-report-detail', el => el.innerText), /000226000104/)
  await page.click('.scrap-report-detail .el-dialog__headerbtn')
  await page.waitForSelector('.scrap-report-detail', { hidden: true })
  await click('.el-radio-button', '报废库')
  await page.waitForFunction(() => document.querySelector('.filter-total strong')?.textContent === '105')
  admin = false
  await page.reload({ waitUntil: 'networkidle0' })
  await click('.el-radio-button', '报废报告')
  await page.waitForFunction(() => document.querySelector('.scrap-reports tbody')?.textContent.includes('已撤销'))
  assert.equal(await page.$$eval('.scrap-reports button', bs => bs.filter(b => ['撤销', '彻底删除'].includes(b.textContent.trim())).length), 0)
  admin = true
  await page.reload({ waitUntil: 'networkidle0' })
  await click('.el-radio-button', '报废报告')
  await page.waitForFunction(() => document.querySelector('.scrap-reports tbody')?.textContent.includes('已撤销'))
  await click('.scrap-reports button', '彻底删除')
  await click('.el-message-box button', '取消')
  await page.waitForSelector('.el-message-box', { hidden: true })
  assert.equal(deleteCount, 0)
  await click('.scrap-reports button', '彻底删除')
  const deleted = page.waitForResponse(r => r.url().endsWith('/scrap-reports/1') && r.request().method() === 'DELETE')
  await click('.el-message-box button', '彻底删除'); assert.equal((await deleted).status(), 204)
  await page.waitForFunction(() => !document.querySelector('.scrap-reports tbody')?.textContent.includes('JA-26-010100001'))
  assert.equal(deleteCount, 1)
  await click('.el-radio-button', '报废库')
  await page.waitForFunction(() => document.querySelector('.filter-total strong')?.textContent === '105')
  await page.setViewport({ width: 390, height: 844 })
  await page.waitForFunction(() => !document.querySelector('.app-shell')?.getAnimations().length)
  assert.ok(await page.$eval('.filter-actions', el => [...el.querySelectorAll('button')].every(b => b.getBoundingClientRect().right <= innerWidth)))
  assert.deepEqual(errors, [])
  console.log('报废报告生成、撤销释放、历史明细、只读权限、撤销后彻底删除、确认取消和手机布局验证通过')
} finally { await browser.close() }
