import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'

const origin=process.env.TEST_BASE_URL || 'http://127.0.0.1:5173'
const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,pipe:true,args:['--no-sandbox']})
try {
  const page=await browser.newPage()
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  const makeSnapshot=(sourceId)=>{
    const quantities={PENDING:0,GOOD:951,BAD:27,SCRAP:33,TEMPORARY:0}
    const detail={inbound_registration_difference:1116,outbound_unlinked_difference:1127,ownership_difference:48,unclassified_registered:0,ledger_calibration:0}
    return {business_date:'2026-10-09',generated_at:'2026-10-09T14:00:00+08:00',source_id:sourceId,quantities,named_total:1011,ledger_total:1048,unreconciled:37,reconciliation:detail,rows:[{spec_id:1,spec_name:'15kg',quantities,named_total:1011,ledger_total:1048,unreconciled:37,reconciliation:detail}]}
  }
  await page.setRequestInterception(true)
  page.on('request',request=>{
    const url=new URL(request.url())
    const respond=data=>request.respond({status:200,contentType:'application/json',body:JSON.stringify(data)})
    if(url.pathname==='/api/auth/me') respond({id:1,username:'tester',name:'测试员',is_superadmin:true,permissions:[]})
    else if(['/api/daily-inventory','/api/monthly-inventory'].includes(url.pathname)) {
      const daily=url.pathname==='/api/daily-inventory'
      const key=url.searchParams.get(daily?'date_to':'month_to')
      const sourceId=url.searchParams.has('source_id')?Number(url.searchParams.get('source_id')):null
      const table=(metric,value)=>({rows:[{metric,category:'PENDING',category_label:'待检入库余额',category_first:true,category_rowspan:1,spec_id:1,spec_name:'15kg',values:{[key]:value},summary:value,modified_months:[]}],totals:{[key]:value},summary:value})
      const formula={opening:0,inbound:4612,outbound:3564,adjustment:0,closing:1048}
      respond({source_id:sourceId,source_name:sourceId===1?'虚构单位':'全部公司',sources:[{id:1,name:'虚构单位',is_active:true}],editable:false,date_from:url.searchParams.get('date_from'),date_to:key,month_from:url.searchParams.get('month_from'),month_to:key,months:[{key,label:key}],tables:{inbound:table('INBOUND_PENDING',4612),outbound:table('OUTBOUND_PENDING',3564),balance:{...table('BALANCE_PENDING',1048),summary_formula:formula}},current_stock:makeSnapshot(sourceId)})
    } else if(url.pathname.startsWith('/api/')) respond({})
    else request.continue()
  })
  await page.goto(origin+'/login')
  await page.evaluate(()=>localStorage.setItem('wms_token','current-stock-test'))
  for(const route of ['daily-inventory','monthly-inventory']) {
    await page.setViewport({width:1440,height:1000})
    await page.goto(`${origin}/${route}`,{waitUntil:'networkidle0'})
    assert.equal((await page.$$('.current-stock')).length, 0, '日/月盘点已移除在库状态区块，即使接口仍返回旧字段')
    assert.ok(!(await page.$eval('main', el=>el.innerText)).includes('见上方在库状态汇总'))
    await page.click('.inventory-filter .el-select')
    await page.waitForFunction(()=>[...document.querySelectorAll('.el-select-dropdown__item')].some(element=>element.textContent.trim()==='虚构单位'&&element.getBoundingClientRect().height>0))
    for(const option of await page.$$('.el-select-dropdown__item')) if((await option.evaluate(element=>element.textContent.trim()))==='虚构单位' && await option.isVisible()) {await option.click();break}
    const response=page.waitForResponse(response=>new URL(response.url()).pathname===`/api/${route}` && new URL(response.url()).searchParams.get('source_id')==='1')
    await page.click('.inventory-filter > .el-button')
    await response
    assert.equal((await page.$$('.current-stock')).length, 0)
    for(const width of [1440,760,390]) {
      await page.setViewport({width,height:1000})
      await page.waitForFunction(()=>!document.querySelector('.app-shell')?.getAnimations().length)
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    }
  }
  assert.deepEqual(errors,[])
  console.log('日/月盘点移除在库状态、保留公司筛选及手机布局通过')
} finally {await browser.close()}
