import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'
const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-sandbox']})
try {
 const page=await browser.newPage(),errors=[],codingRequests=[],summaryRequests=[],calendarRequests=[],generations=[],quality=[]
 const base=process.env.TEST_BASE_URL||'http://127.0.0.1:5179'
 page.on('pageerror',e=>errors.push(e.message))
 await page.setViewport({width:1440,height:1100})
 const sources=[{id:1,name:'虚构客户',is_active:true}],specs=[{id:1,name:'15kg',is_active:true},{id:2,name:'5kg',is_active:true}]
 const line=(id,spec,zone='GOOD')=>({id,bottle_id:id,stock_bottle_id:id,stock_zone:zone,spec_id:spec,sequence:id,body_code:`ABC25${String(id).padStart(7,'0')}`,manufacture_date:'2025-01-01',manufacturer:'虚构厂家',volume:spec===1?35:12,inspection_result:'GOOD',is_unverified:false})
 const existing={id:1,document_no:'JYEXIST',inspection_date:'2026-10-01',source_dates:['2026-10-01'],customer_name:'虚构客户',inspector_name:'测试检验员',status:'ACTIVE',is_archived:false,is_retry:false,lines:[line(1,1),line(2,2),line(3,2,'OUTBOUND')],total_quantity:3,export_dates:{}}
 const docs=[existing]
 await page.setRequestInterception(true)
 page.on('request',r=>{
  const url=new URL(r.url()),path=url.pathname
  const send=data=>r.respond({status:200,contentType:'application/json',body:JSON.stringify(data)})
  if(path==='/api/auth/me')send({id:1,name:'测试',username:'tester',is_superadmin:true,permissions:[]})
  else if(path==='/api/options')send({sources,specs,users:[],manufacturers:[]})
  else if(path==='/api/coding/review-bottles'||path==='/api/coding/summary'){
   const selected=url.searchParams.getAll('spec_ids').map(Number)
   const rows=[line(1,1),line(2,2)].filter(row=>!selected.length||selected.includes(row.spec_id))
   if(path.endsWith('/summary')){summaryRequests.push(selected);send({total:rows.length,items:rows.map(row=>({spec_id:row.spec_id,spec_name:specs.find(s=>s.id===row.spec_id).name,user_name:'测试',quantity:1}))})}
   else {codingRequests.push(selected);send({total:rows.length,suspect_count:0,items:rows.map(row=>({...row,source_id:1,coding_customer_id:1,coding_sequence:row.id,coding_date:'2026-10-01',zone:'GOOD',process_status:'INSPECTED'}))})}
  }else if(path==='/api/inspection-documents/generation-dates'){
   const ids=url.searchParams.getAll('spec_ids').map(Number);calendarRequests.push(ids)
   send([{date:'2026-10-01',quantity:ids.length===1?1:2,customer_count:1,generated:false,selectable:true}])
  }else if(path==='/api/inspection-documents/generate'){
   const payload=JSON.parse(r.postData());generations.push(payload)
   const created={...existing,id:2,document_no:'JYCREATED',total_quantity:1,lines:[line(10,1)],generation_spec_ids:payload.spec_ids};docs.push(created);send([created])
  }else if(path==='/api/inspection-documents')send({items:docs,total:docs.length})
  else if(/^\/api\/inspection-documents\/\d+$/.test(path))send(docs.find(d=>d.id===Number(path.split('/').at(-1))))
  else if(path.endsWith('/quality')){
   const payload=JSON.parse(r.postData());quality.push(payload)
   const row=existing.lines.find(l=>l.id===Number(path.split('/').at(-2)));row.stock_zone=payload.zone;row.inspection_result='BAD';send(existing)
  }else if(path.endsWith('/split-history'))send({items:[],total:0})
  else if(path.startsWith('/api/'))send({})
  else r.continue()
 })
 const clickText=(selector,label)=>page.$$eval(selector,(els,label)=>{const el=els.find(e=>e.textContent.includes(label)&&e.getBoundingClientRect().height>0);if(!el)throw Error('Missing '+label);el.click()},label)
 const option=async(label)=>{await page.waitForFunction(label=>[...document.querySelectorAll('.el-select-dropdown__item')].some(e=>e.textContent===label&&e.getBoundingClientRect().height>0),{},label);await page.$$eval('.el-select-dropdown__item',(els,label)=>els.find(e=>e.textContent===label&&e.getBoundingClientRect().height>0).click(),label)}
 await page.goto(base+'/login');await page.evaluate(()=>localStorage.setItem('wms_token','test-token'))
 await page.goto(base+'/coding',{waitUntil:'networkidle0'})
 await page.click('.coding-spec .el-select__wrapper');await option('5kg');await page.keyboard.press('Escape')
 await clickText('.suspect-filters button','查询')
 await page.waitForFunction(()=>document.querySelector('.suspect-header')?.textContent.includes('共 1 条'))
 assert.deepEqual(codingRequests.at(-1),[2]);assert.deepEqual(summaryRequests.at(-1),[2])
 await clickText('.suspect-filters button','重置')
 await page.waitForFunction(()=>document.querySelector('.suspect-header')?.textContent.includes('共 2 条'))
 await page.goto(base+'/inspection-documents?date=2026-10-01&generate=1',{waitUntil:'networkidle0'})
 await page.click('.generation-customer .el-select__wrapper');await option('虚构客户')
 await page.click('.generation-spec .el-select__wrapper');await option('15kg');await page.keyboard.press('Escape')
 await page.waitForFunction(()=>document.querySelector('.generation-days small')?.textContent==='1 只待生成')
 assert.deepEqual(calendarRequests.at(-1),[1])
 await clickText('.generation-toolbar button','全选')
 await page.click('.generation-spec .el-select__wrapper');await clickText('.el-select-dropdown button','全选规格');await page.keyboard.press('Escape')
 await page.waitForFunction(()=>document.querySelector('.generation-days small')?.textContent==='2 只待生成')
 assert.deepEqual(calendarRequests.at(-1),[1,2])
 assert.equal(await page.$$('.generation-days input:checked').then(rows=>rows.length),0)
 await page.click('.generation-spec .el-select__wrapper');await clickText('.el-select-dropdown button','清空筛选');await option('15kg');await page.keyboard.press('Escape')
 await page.waitForFunction(()=>document.querySelector('.generation-days small')?.textContent==='1 只待生成')
 await clickText('.generation-toolbar button','全选')
 await page.click('input[placeholder="选择检验单日期"]');await page.keyboard.type('2026-10-08');await page.keyboard.press('Enter')
 await clickText('.el-dialog__footer button','按客户合并生成');await page.waitForSelector('.detail-header')
 assert.deepEqual(generations[0].spec_ids,[1])
 await page.goto(base+'/inspection-documents',{waitUntil:'networkidle0'})
 await page.$$eval('.el-table__body-wrapper tr',rows=>rows.find(r=>r.textContent.includes('JYEXIST')).querySelector('button').click())
 await page.waitForSelector('.detail-search input')
 await page.type('.detail-search input','0000002')
 await page.waitForFunction(()=>document.querySelector('.detail-search')?.textContent.includes('找到 1 / 3'))
 await clickText('.el-table__body-wrapper button','转不良品');await clickText('.el-message-box button','确认转入')
 await page.waitForFunction(()=>document.querySelector('.detail-search')?.textContent.includes('找到 1 / 3')&&[...document.querySelectorAll('.el-table__body-wrapper')].some(el=>el.textContent.includes('不良品')))
 assert.deepEqual(quality[0],{zone:'BAD',expected_zone:'GOOD'})
 await page.waitForFunction(()=>[...document.querySelectorAll('.el-table__body-wrapper button')].some(b=>b.textContent.includes('转报废')&&!b.disabled))
 await clickText('.el-table__body-wrapper button','转报废');await clickText('.el-message-box button','确认转入')
 await page.waitForFunction(()=>[...document.querySelectorAll('.el-table__body-wrapper')].some(el=>el.textContent.includes('已报废')))
 assert.deepEqual(quality[1],{zone:'SCRAP',expected_zone:'BAD'})
 assert.ok(await page.$$eval('.el-table__body-wrapper button',buttons=>buttons.some(b=>b.textContent.includes('导出 Word')&&b.disabled)))
 await page.setViewport({width:390,height:1000});await new Promise(r=>setTimeout(r,500))
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
 assert.deepEqual(errors,[])
 console.log('抄码规格筛选与汇总、按规格生成、检验单搜索定位和质量快速转库、合格报告保护及窄屏布局通过')
}finally{await browser.close()}
