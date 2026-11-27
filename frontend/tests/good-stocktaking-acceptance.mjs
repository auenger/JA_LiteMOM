import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
import puppeteer from 'puppeteer-core'

const origin=process.env.TEST_BASE_URL || 'http://127.0.0.1:5189'
const evidence=new URL('../../docs/features/good-stocktaking/evidence/',import.meta.url)
const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,pipe:true,args:['--no-sandbox']})
const checkpoints=[],requests=[],errors=[]
try {
  const page=await browser.newPage();await page.setViewport({width:1500,height:1100})
  page.on('pageerror',e=>errors.push(e.message))
  const row=(owner,spec,q=1)=>({source_id:owner,source_name:'虚构同名单位',source_active:true,spec_id:spec,spec_name:'虚构同名规格',spec_active:true,book_quantity:q})
  const rows=[row(1,1,10),row(2,1,4),row(3,1,3),row(4,1,2),...Array.from({length:41},(_,i)=>row(i+5,i%2+1))]
  const base={business_date:'2056-10-23',generated_at:'2056-10-23T10:30:00+08:00',rows}
  let data=base,mode='ready',held=[],calls=0,userId=1
  const unexpected=[]
  await page.setRequestInterception(true)
  page.on('request',r=>{
    const path=new URL(r.url()).pathname
    if(!path.startsWith('/api/')) return r.continue()
    requests.push({method:r.method(),path})
    const respond=(body,status=200)=>r.respond({status,contentType:'application/json',body:JSON.stringify(body)}).catch(()=>{})
    if(path==='/api/auth/me') return respond({id:userId,username:'fictional',name:'虚构验收员',permissions:['bottle_zones:view'],is_superadmin:false})
    if(path==='/api/menu-settings') return respond({groups:[],version:1})
    if(path==='/api/options') return respond({sources:[],specs:[]})
    if(path==='/api/bottle-zones') return respond({zones:{},bottles:{items:[],total:0},stock_by_spec:[],adjustments:[],manual_good:0,manual_bad:0})
    if(path==='/api/good-stocktaking') {
      calls++
      if(mode==='hold') {held.push(()=>respond(data));return}
      if(mode==='network') return r.abort('internetdisconnected')
      if(mode==='401') return respond({detail:'虚构失效'},401)
      return respond(data)
    }
    unexpected.push(path);return r.abort()
  })
  await page.goto(origin+'/login');await page.evaluate(()=>localStorage.setItem('wms_token','fictional-stage4'))
  const ready=()=>page.waitForSelector('.totals')
  const enter=async()=>{await page.goto(origin+'/good-stocktaking',{waitUntil:'networkidle0'});await ready()}
  const type=async(key,value)=>{await page.$eval(`input[data-key="${key}"]`,(el,v)=>{el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))},value)}
  const text=()=>page.$eval('.totals',e=>e.innerText.replace(/\s+/g,' '))
  const click=async t=>{
    await page.evaluate(()=>window.scrollTo(0,0))
    for(const b of await page.$$('button')) if(await b.isVisible() && (await b.evaluate(e=>e.innerText.trim()))===t){await b.click();return}
    throw new Error('Missing button '+t)
  }
  const select=async(cls,id)=>{
    await page.click(cls)
    await page.waitForFunction(id=>[...document.querySelectorAll('.el-select-dropdown__item')].some(e=>e.getBoundingClientRect().height>0&&e.innerText.endsWith(' #'+id)),{},id)
    await page.evaluate(id=>[...document.querySelectorAll('.el-select-dropdown__item')].find(e=>e.getBoundingClientRect().height>0&&e.innerText.endsWith(' #'+id)).click(),id)
    await page.waitForFunction(()=>![...document.querySelectorAll('.el-select-dropdown__item')].some(e=>e.getBoundingClientRect().height>0))
  }
  const refresh=async(confirm=true)=>{
    await click(await page.$('.el-alert--error')?'重试读取账面':'刷新账面')
    const box=await page.$('.el-message-box')
    if(box && await box.isVisible()) {
      await click(confirm?'确认刷新':'取消')
      await page.waitForSelector('.el-message-box',{hidden:true})
    }
  }
  await enter()
  // Every raw value passes through the real el-input update/render path.
  for(const raw of ['', ' ', '0', '000', '12', '-1','1.5','abc','NaN','Infinity','1e3','9007199254740991','9007199254740992']) {
    await type('1:1',raw)
    assert.equal(await page.$eval('input[data-key="1:1"]',e=>e.value),raw)
    const invalid=['-1','1.5','abc','NaN','Infinity','1e3','9007199254740992'].includes(raw)
    const empty=!raw.trim()
    const status=await page.$eval('input[data-key="1:1"]',e=>e.closest('tr').innerText)
    assert.ok(status.includes(invalid?'输入无效':empty?'未盘点':raw==='12'||raw==='9007199254740991'?'盘盈':'盘亏'),raw)
    assert.equal(await page.$eval('.export-csv',e=>e.disabled),invalid)
    checkpoints.push('raw '+JSON.stringify(raw)+': preserved and classified')
  }
  await type('1:1','12');await type('2:1','0');await type('3:1','3')
  assert.equal(await text(),'账面合计 60 只 已盘点 3 项 盘盈 2 只 盘亏 4 只')
  const initialCalls=calls
  await select('.source-filter',1)
  assert.equal(await text(),'账面合计 10 只 已盘点 1 项 盘盈 2 只 盘亏 0 只')
  await select('.spec-filter',2)
  await page.waitForFunction(()=>document.querySelector('.el-table__empty-text')?.innerText==='当前筛选无结果')
  assert.ok(await page.$eval('.export-csv',e=>e.disabled))
  await click('清空筛选');await select('.spec-filter',2)
  assert.equal(await text(),'账面合计 20 只 已盘点 0 项 盘盈 0 只 盘亏 0 只')
  await select('.source-filter',6)
  await page.waitForSelector('input[data-key="6:2"]')
  await type('6:2','9')
  assert.equal(await text(),'账面合计 1 只 已盘点 1 项 盘盈 8 只 盘亏 0 只')
  await click('清空筛选');await select('.source-filter',5)
  await page.waitForSelector('input[data-key="5:1"]')
  assert.equal(await page.$eval('input[data-key="5:1"]',e=>e.value),'')
  await select('.source-filter',6);await page.waitForSelector('input[data-key="6:2"]')
  assert.equal(await page.$eval('input[data-key="6:2"]',e=>e.value),'9')
  assert.equal(calls,initialCalls)
  checkpoints.push('same-name distinct IDs / source / spec / AND / empty / clear / drafts retained; no GET')
  // Current-filter export covers all pages and not hidden source IDs.
  await click('清空筛选');await select('.spec-filter',1)
  await page.evaluate(()=>{window.blobs=[];const old=URL.createObjectURL;URL.createObjectURL=b=>{window.blobs.push(b);return old(b)}})
  await page.click('.export-csv')
  const csv=await page.evaluate(async()=>window.blobs.at(-1).text())
  const csvLines=csv.trimEnd().split('\r\n')
  assert.equal(csvLines.length,26)
  assert.ok(csvLines.slice(1).every(line=>line.split(',')[2]==='"1"'))
  assert.equal(calls,initialCalls)
  checkpoints.push('spec filter CSV: 25 rows over two pages, all spec ID=1, no reload')
  // Refresh confirmation: zero / valid / invalid / hidden nonempty all cancel without GET.
  await click('清空筛选')
  for(const raw of ['0','12','abc']) {
    await type('1:1',raw);const oldCalls=calls
    await refresh(false)
    assert.equal(calls,oldCalls);assert.equal(await page.$eval('input[data-key="1:1"]',e=>e.value),raw)
  }
  await select('.source-filter',5);const oldCalls=calls;await refresh(false);assert.equal(calls,oldCalls)
  // Keep existing ID after refresh; clear ID absent from replacement.
  await refresh();await ready()
  await page.waitForSelector('input[data-key="5:1"]')
  data={...base,rows:[row(1,1,Number.MAX_SAFE_INTEGER),row(2,1,Number.MAX_SAFE_INTEGER)]}
  await refresh();await ready()
  assert.equal(await text(),'账面合计 18014398509481982 只 已盘点 0 项 盘盈 0 只 盘亏 0 只')
  checkpoints.push('refresh confirmation zero/valid/invalid/hidden; retained/removed filter ID; exact BigInt rendered')
  // Real browser transport failure and actual Axios 15000ms timeout.
  for(const fault of ['network','hold']) {
    mode=fault;const started=Date.now();await refresh()
    await page.waitForFunction(()=>!!document.querySelector('.el-alert--error'),{timeout:22000})
    assert.equal(await page.$('.totals'),null)
    assert.ok(await page.$eval('.export-csv',e=>e.disabled))
    const guarded=await page.evaluate(()=>{
      let instance=document.querySelector('.good-stocktaking').__vueParentComponent
      while(instance && typeof instance.setupState.download!=='function')instance=instance.parent
      if(!instance)throw new Error('Cannot inspect export handler in local development build')
      const before=window.blobs.length
      instance.setupState.download()
      return window.blobs.length===before
    })
    assert.ok(guarded,'direct handler must reject error-state export')
    if(fault==='hold') assert.ok(Date.now()-started>=14000)
    checkpoints.push(fault==='hold'?'actual Axios 15s timeout: error, no totals/export':'transport abort: error, no totals/export')
    mode='ready';data=base;await refresh();await ready()
  }
  for(const malformed of [
    {...base,generated_at:'garbage'},
    {...base,rows:[rows[0],{...rows[1],book_quantity:9007199254740992}]},
    {...base,rows:[rows[0],{...rows[1],source_name:''}]},
  ]) {
    data=malformed;await refresh()
    await page.waitForSelector('.el-alert--error')
    assert.equal(await page.$('.totals'),null)
    assert.ok(await page.$eval('.export-csv',e=>e.disabled))
    data=base;await refresh();await ready()
  }
  checkpoints.push('direct export handler guarded in error; malformed timestamp/unsafe quantity/partial invalid row rejected atomically')
  // Unmount while a request is held; late response cannot restore old component.
  mode='hold';await refresh();await page.waitForFunction(()=>document.querySelector('[role="status"]')?.innerText.includes('正在加载'))
  await page.evaluate(async()=>{const {default:router}=await import('/src/router.ts');await router.push('/bottle-zones')})
  for(const release of held.splice(0)) await release()
  assert.equal(await page.$('.good-stocktaking'),null)
  mode='ready';await enter();assert.equal(await page.$eval('input[data-key="1:1"]',e=>e.value),'')
  checkpoints.push('unmount held request, release late, reenter clean')
  // Same mounted component user change invalidates data and drafts.
  await type('1:1','8');userId=2
  await page.evaluate(async()=>{const {auth}=await import('/src/auth.ts');auth.user={...auth.user,id:2}})
  await page.waitForFunction(()=>document.querySelector('input[data-key="1:1"]')?.value===''&&!!document.querySelector('.totals'))
  checkpoints.push('same-component identity change: reload and drafts cleared')
  // Second tab has its own draft, while first retains its own input.
  await type('1:1','7')
  const second=await browser.newPage()
  await second.setRequestInterception(true)
  second.on('request',r=>{
    const path=new URL(r.url()).pathname
    if(!path.startsWith('/api/'))return r.continue()
    requests.push({method:r.method(),path})
    const body=path==='/api/auth/me'?{id:2,name:'虚构',permissions:['bottle_zones:view'],is_superadmin:false}:path==='/api/good-stocktaking'?base:{groups:[],version:1}
    return r.respond({status:200,contentType:'application/json',body:JSON.stringify(body)})
  })
  await second.goto(origin+'/good-stocktaking',{waitUntil:'networkidle0'})
  assert.equal(await second.$eval('input[data-key="1:1"]',e=>e.value),'')
  assert.equal(await page.$eval('input[data-key="1:1"]',e=>e.value),'7');await second.close()
  await page.click('.topbar-logout');await page.waitForFunction(()=>location.pathname==='/login')
  await page.evaluate(()=>localStorage.setItem('wms_token','fictional-stage4'));await enter()
  assert.equal(await page.$eval('input[data-key="1:1"]',e=>e.value),'')
  checkpoints.push('independent tabs; logout/reenter drafts empty')
  mode='401';await refresh();await page.waitForFunction(()=>location.pathname==='/login')
  assert.equal(await page.evaluate(()=>localStorage.getItem('wms_token')),null)
  checkpoints.push('API 401 clears session and goes login')
  assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);assert.ok(requests.every(r=>r.method==='GET'))
  await writeFile(new URL('stage4-extra-browser.json',evidence),JSON.stringify({checkpoints,requests,pageerrors:errors},null,2))
  console.log('PASS Stage4 extra browser: '+checkpoints.join('; '))
} catch(error) {
  console.error('CHECKPOINTS',checkpoints)
  const pages=await browser.pages()
  for(const page of pages) if(page.url().includes('/good-stocktaking'))console.error('STATE',await page.$eval('.good-stocktaking',e=>e.innerText))
  throw error
} finally {await browser.close()}
