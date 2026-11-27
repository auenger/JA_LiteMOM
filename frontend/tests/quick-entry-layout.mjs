import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'

const baseUrl = process.env.TEST_BASE_URL || 'http://127.0.0.1:5173'
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: 'new', pipe: true,
  args: ['--no-sandbox', '--disable-gpu', '--no-first-run'],
})

try {
  const page = await browser.newPage()
  await page.setViewport({ width: 375, height: 812, deviceScaleFactor: 1 })
  const user = { id: 1, username: 'test', name: '测试员', is_active: true, is_superadmin: true, permissions: [] }
  await page.setRequestInterception(true)
  const savedCodes = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (path === '/api/auth/me') request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(user) })
    else if (path === '/api/options') request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({
      sources: [{ id: 1, name: '测试单位', sort_order: 1, is_default: true, is_active: true }], manufacturers: [], specs: [{ id: 1, name: '15kg', sort_order: 1, is_default: true, is_active: true }],
      code_prefixes: [{ id: 1, name: '常用前缀', value: '055' }],
      inspection_notes: [{ id: 1, name: '正常', value: '正常' }],
      date_presets: [{ id: 1, name: '去年生产', value: '2025.09' }],
    }) })
    else if (path === '/api/coding/pool') request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({
      total_remaining: 10,
      batches: { items: [{ id: 1, remaining: 10, specs: [{ spec_id: 1, spec_name: '15kg', remaining: 10 }] }] },
    }) })
    else if (path === '/api/coding/summary') request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ total: 0, items: [] }) })
    else if (path === '/api/quick-entry') {
      const payload = JSON.parse(request.postData())
      savedCodes.push(payload.body_code)
      request.respond({ status: 201, contentType: 'application/json', body: JSON.stringify({ ...payload, id: savedCodes.length, coding_sequence: savedCodes.length }) })
    }
    else if (path.startsWith('/api/')) request.respond({ status: 200, contentType: 'application/json', body: '{}' })
    else request.continue()
  })

  await page.goto(baseUrl)
  await page.evaluate((value) => {
    localStorage.setItem('wms_token', 'test-token')
    localStorage.setItem('wms_user', JSON.stringify(value))
  }, user)
  await page.goto(`${baseUrl}/quick-coding`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.choice-button')

  const layout = await page.evaluate(() => {
    const page = document.querySelector('.quick-entry-page')
    const sections = [...page.querySelectorAll('.quick-form .quick-section')].map((el) => el.getAttribute('aria-label'))
    const topLevel = [...page.children].map((el) => el.classList.contains('quick-form') ? '录入区' : el.classList.contains('page-header') ? '页面说明' : el.classList.contains('quick-context') ? '统计' : '其他')
    const dateButton = [...page.querySelectorAll('.shortcut-row button')].find((el) => el.textContent.includes('2025.09'))
    const choice = page.querySelector('.choice-button')
    const spec = choice.querySelector('span:not(.game-icon)')
    return {
      sections, topLevel, dateButtonText: dateButton?.textContent.trim(),
      choicePadding: getComputedStyle(choice).paddingTop,
      shortcutPadding: getComputedStyle(dateButton).paddingTop,
      fieldMargin: getComputedStyle(page.querySelector('.quick-fields .el-form-item')).marginBottom,
      visibleFieldLabels: page.querySelectorAll('.quick-fields .el-form-item__label').length,
      visibleSectionTitles: page.querySelectorAll('.quick-form .quick-label').length,
      inputNames: [...page.querySelectorAll('.quick-fields input')].map((input) => input.getAttribute('aria-label')).filter(Boolean),
      overflow: document.documentElement.scrollWidth > window.innerWidth,
      removedHints: !page.textContent.includes('只显示当前来源仍有待抄码余量的规格') && !page.textContent.includes('扫描编号后按回车可直接抄码'),
    }
  })
  assert.deepEqual(layout.sections, ['选择供瓶单位', '录入钢瓶信息', '选择钢瓶规格'])
  assert.deepEqual(layout.topLevel.slice(0, 3), ['录入区', '页面说明', '统计'])
  assert.equal(layout.dateButtonText, '2025.09')
  assert.equal(layout.choicePadding, '4px')
  assert.equal(layout.shortcutPadding, '2px')
  assert.equal(layout.fieldMargin, '8px')
  assert.equal(layout.visibleFieldLabels, 0)
  assert.equal(layout.visibleSectionTitles, 0)
  assert.ok(layout.inputNames.includes('瓶身编号'))
  assert.ok(layout.inputNames.includes('生产厂家'))
  assert.ok(layout.inputNames.includes('生产日期'))
  assert.ok(!layout.inputNames.includes('检测备注（选填）'))
  assert.equal(layout.overflow, false)
  assert.equal(layout.removedHints, true)
  assert.match(await page.$eval('.date-missing-warning', element => element.textContent), /请选择对应的生产日期.*未填写仍可保存.*标黄提醒/)
  await page.$$eval('.shortcut-row button', buttons => buttons.find(button => button.textContent.includes('2025.09'))?.click())
  await page.waitForFunction(() => !document.querySelector('.date-missing-warning'))
  const codeSelector = 'input[aria-label="瓶身编号"]'
  await page.type(codeSelector, '055111111111')
  await page.$eval(codeSelector, (input) => input.blur())
  await page.click(codeSelector)
  await new Promise((resolve) => setTimeout(resolve, 30))
  const selection = await page.$eval(codeSelector, (input) => ({
    value: input.value, start: input.selectionStart, end: input.selectionEnd,
  }))
  assert.equal(selection.value, '055111111111')
  assert.equal(selection.start, 0)
  assert.equal(selection.end, selection.value.length)
  for (const length of [11, 13, 14, 20]) {
    await page.$eval(codeSelector, (input, length) => { input.value = '1'.repeat(length); input.dispatchEvent(new Event('input', { bubbles: true })) }, length)
    await page.waitForSelector('.code-length-error')
    assert.equal(await page.$eval('.quick-submit', button => button.disabled), true)
    await page.focus(codeSelector)
    await page.keyboard.press('Enter')
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(savedCodes.length, 0)
  }
  await page.$eval(codeSelector, input => { input.value = '055240000001'; input.dispatchEvent(new Event('input', { bubbles: true })) })
  await page.waitForFunction(() => document.querySelector('.code-length-error')?.textContent.includes('生产年份'))
  assert.equal(await page.$eval('.quick-submit', button => button.disabled), true)
  await page.keyboard.press('Enter')
  assert.equal(savedCodes.length, 0)
  await page.$eval(codeSelector, input => { input.value = '055250000001'; input.dispatchEvent(new Event('input', { bubbles: true })) })
  await page.waitForFunction(() => !document.querySelector('.quick-submit').disabled)
  for (const length of [1, 9, 10, 12]) {
    await page.$eval(codeSelector, (input, length) => { input.value = '2'.repeat(length); input.dispatchEvent(new Event('input', { bubbles: true })) }, length)
    await page.waitForFunction(() => !document.querySelector('.quick-submit').disabled)
    assert.equal(await page.$$('.code-length-warning').then(elements => elements.length), length <= 10 ? 1 : 0)
    if (length < 10) assert.match(await page.$eval('.code-length-warning', element => element.textContent), /少于 10 位.*仍可正常保存/)
    if (length === 10) {
      assert.match(await page.$eval('.code-length-warning', element => element.textContent), /编号为 10 位.*仍可正常保存/)
      await page.focus(codeSelector)
      await page.keyboard.press('Enter')
    } else await page.click('.quick-submit')
    await page.waitForFunction(() => document.querySelector('input[aria-label="瓶身编号"]').value === '')
    await page.waitForSelector('.quick-entry-page .el-loading-mask', { hidden: true })
    await page.waitForFunction(() => document.querySelector('.quick-submit').textContent.includes('抄码并继续'))
    assert.equal(savedCodes.at(-1), '2'.repeat(length))
  }
  // 半角中横杠保留并参与原有位数与年份校验，其他字符仍过滤。
  await page.$$eval('.shortcut-row button', buttons => buttons.find(button => button.textContent.includes('2025.09'))?.click())
  for (const code of ['ABC25-12345', 'ABC25-1234567']) {
    await page.$eval(codeSelector, (input, value) => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })) }, code)
    await page.waitForFunction(value => document.querySelector('input[aria-label="瓶身编号"]').value === value && document.querySelector('.quick-submit').disabled, {}, code)
    assert.match(await page.$eval('.code-length-error', element => element.textContent), /编号/)
  }
  await page.$eval(codeSelector, input => { input.value = 'ABC24-123456'; input.dispatchEvent(new Event('input', { bubbles: true })) })
  await page.waitForFunction(() => document.querySelector('.code-length-error')?.textContent.includes('生产年份'))
  await page.$eval(codeSelector, input => { input.value = 'abc25-12 34/56'; input.dispatchEvent(new Event('input', { bubbles: true })) })
  await page.waitForFunction(() => document.querySelector('input[aria-label="瓶身编号"]').value === 'ABC25-123456' && !document.querySelector('.quick-submit').disabled)
  await page.focus(codeSelector)
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('input[aria-label="瓶身编号"]').value === '')
  assert.equal(savedCodes.at(-1), 'ABC25-123456')
  assert.equal(savedCodes.length, 5)
  console.log('快捷抄码位数拦截、回车拦截、短码警告、10 位回车保存及中横杠保留通过')

} finally {
  await browser.close()
}
