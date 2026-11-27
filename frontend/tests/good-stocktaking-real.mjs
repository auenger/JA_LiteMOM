import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
import puppeteer from 'puppeteer-core'

// The Python acceptance test owns the HTTP server and disposable database.
const origin=process.env.TEST_BASE_URL || 'http://127.0.0.1:5189'
const evidence=new URL('../../docs/features/good-stocktaking/evidence/',import.meta.url)
const login=await fetch(origin+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'stage4_viewer',password:'stage4-fictional'})})
assert.equal(login.status,200)
const session=await login.json()
assert.deepEqual(session.user.permissions,['bottle_zones:view'])
const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,pipe:true,args:['--no-sandbox']})
try {
  const page=await browser.newPage()
  await page.setViewport({width:1500,height:1000})
  const requests=[],errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.setRequestInterception(true)
  page.on('request',r=>{
    const path=new URL(r.url()).pathname
    if(path.startsWith('/api/')) {
      requests.push({path,method:r.method()})
      if(r.method()!=='GET') return r.abort()
    }
    return r.continue()
  })
  await page.goto(origin+'/login')
  await page.evaluate(s=>{localStorage.setItem('wms_token',s.access_token);localStorage.setItem('wms_user',JSON.stringify(s.user))},session)
  const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/good-stocktaking')
  await page.goto(origin+'/good-stocktaking',{waitUntil:'networkidle0'})
  const snapshot=await (await response).json()
  assert.deepEqual(snapshot.rows.map(r=>r.book_quantity),[10,4])
  await page.waitForSelector('.totals')
  const keys=snapshot.rows.map(r=>`${r.source_id}:${r.spec_id}`)
  for(const [i,value] of ['12','0'].entries()) {
    await page.type(`input[data-key="${keys[i]}"]`,value)
  }
  const totals=await page.$eval('.totals',e=>e.innerText.replace(/\s+/g,' '))
  assert.equal(totals,'账面合计 14 只 已盘点 2 项 盘盈 2 只 盘亏 4 只')
  await page.evaluate(()=>{window.csvBlobs=[];const original=URL.createObjectURL;URL.createObjectURL=b=>{window.csvBlobs.push(b);return original(b)}})
  await page.click('.export-csv')
  const csv=await page.evaluate(async()=>window.csvBlobs.at(-1).text())
  // Independent CSV parser (not the application exporter).
  function parse(text) {
    const records=[];let row=[],field='',q=false
    for(let i=0;i<text.length;i++) {
      const c=text[i]
      if(c==='"') {if(q&&text[i+1]==='"'){field+='"';i++}else q=!q}
      else if(c===','&&!q){row.push(field);field=''}
      else if(c==='\r'&&text[i+1]==='\n'&&!q){row.push(field);records.push(row);row=[];field='';i++}
      else field+=c
    }
    assert.equal(q,false);return records
  }
  const parsed=parse(csv.replace(/^\ufeff/,''))
  assert.equal(parsed.length,3)
  for(let i=0;i<2;i++) {
    assert.equal(parsed[i+1][0],String(snapshot.rows[i].source_id))
    assert.equal(parsed[i+1][4],String(snapshot.rows[i].book_quantity))
    assert.equal(parsed[i+1][5],['12','0'][i])
    assert.equal(parsed[i+1][6],['2','-4'][i])
    assert.equal(parsed[i+1][9],snapshot.generated_at)
  }
  // Visible banner explicitly labels the screenshot as fictional isolated seed data.
  await page.evaluate(()=>{const b=document.createElement('p');b.textContent='Stage 4 独立验收 · 虚构隔离数据库种子数据 · 真实 API / stock_at · 非生产数据';b.style.cssText='padding:14px;background:#fff1b8;color:#614700;font-weight:bold';document.querySelector('.good-stocktaking').prepend(b)})
  await page.screenshot({path:new URL('stage4-real-isolated.png',evidence).pathname,fullPage:true})
  await writeFile(new URL('stage4-real.csv',evidence),'\ufeff'+csv.replace(/^\ufeff/,''))
  await writeFile(new URL('stage4-real-snapshot.json',evidence),JSON.stringify(snapshot,null,2))
  // Refresh cancellation and successful replacement use real HTTP too.
  const clickText=async text=>{
    await page.evaluate(()=>window.scrollTo(0,0))
    for(const b of await page.$$('button')) if(await b.isVisible() && (await b.evaluate(e=>e.innerText.trim()))===text) {await b.click();return}
    throw new Error('Missing button '+text)
  }
  const count=()=>requests.filter(r=>r.path==='/api/good-stocktaking').length
  const before=count()
  await clickText('刷新账面');await page.waitForSelector('.el-message-box');await clickText('取消')
  await page.waitForSelector('.el-message-box',{hidden:true})
  assert.equal(count(),before)
  assert.equal(await page.$eval(`input[data-key="${keys[1]}"]`,e=>e.value),'0')
  await clickText('刷新账面');await page.waitForSelector('.el-message-box');await clickText('确认刷新')
  await page.waitForSelector('.el-message-box',{hidden:true})
  await page.waitForFunction(k=>document.querySelector(`input[data-key="${k}"]`)?.value==='' && document.querySelector('.totals'),{},keys[0])
  assert.equal(count(),before+1)
  // Independent existing entrypoints: actual HTTP read smoke, no editing/export templates.
  const legacyResponse=await fetch(origin+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'stage4_legacy',password:'stage4-fictional'})})
  assert.equal(legacyResponse.status,200)
  const legacy=await legacyResponse.json()
  await page.evaluate(s=>{localStorage.setItem('wms_token',s.access_token);localStorage.setItem('wms_user',JSON.stringify(s.user))},legacy)
  const legacyResults=[]
  for(const [route,endpoint,title] of [
    ['/bottle-zones','/api/bottle-zones','钢瓶库存'],
    ['/bottle-quality','/api/bottles','质量分类库'],
    ['/daily-inventory','/api/daily-inventory','日度盘点'],
    ['/monthly-inventory','/api/monthly-inventory','月度盘点'],
  ]) {
    const response=page.waitForResponse(r=>new URL(r.url()).pathname===endpoint)
    await page.goto(origin+route,{waitUntil:'networkidle0'})
    assert.equal((await response).status(),200,route)
    assert.ok((await page.$eval('main',e=>e.innerText)).includes(title))
    assert.equal(await page.$('.el-alert--error'),null,route)
    legacyResults.push({route,status:200,title})
  }
  await writeFile(new URL('stage4-legacy-entries.json',evidence),JSON.stringify(legacyResults,null,2))
  assert.deepEqual(errors,[])
  assert.ok(requests.every(r=>r.method==='GET'))
  await writeFile(new URL('stage4-real-requests.json',evidence),JSON.stringify(requests,null,2))
  console.log('PASS real HTTP → stock_at → Vue → CSV; viewer only; book 10/4, counted 12/0, surplus 2 shortage 4; refresh cancel/success; all browser API GET; fictional isolated data.')
} finally {await browser.close()}
