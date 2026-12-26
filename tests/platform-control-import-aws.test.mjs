import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { createControlImportAwsRequest, guardImportAws } from '../ops/platform-hosting-deploy-v1/control-import-aws.mjs'

const exec = promisify(execFile)
const config = { region:'ca-central-1', profile:'offline-import' }
const unicode = '中文 — café 日本語 العربية 😀 \u0301 \\ " \n '

test('import CLI keeps Unicode UTF-8 in large JSON input and output, scoped to children', async () => {
  const previous = [process.env.AWS_CLI_OUTPUT_ENCODING,process.env.AWS_CLI_FILE_ENCODING]
  const input = { TableName:'synthetic-table', Item:{ payload:{ S:unicode.repeat(9000) } } }
  let path
  const request = createControlImportAwsRequest({ ...config, run:async (file,args,options) => {
    assert.equal(file,'aws')
    assert.equal(options.env.AWS_CLI_OUTPUT_ENCODING,'UTF-8')
    assert.equal(options.env.AWS_CLI_FILE_ENCODING,'UTF-8')
    assert.equal(options.encoding,'buffer')
    path = args.at(-1).slice('file://'.length)
    assert.deepEqual(JSON.parse(await readFile(path,'utf8')),input)
    return { stdout:Buffer.from(JSON.stringify(input),'utf8') }
  } })
  assert.deepEqual(await request('dynamodb','put-item',input),input)
  await assert.rejects(readFile(path),{code:'ENOENT'})
  assert.deepEqual([process.env.AWS_CLI_OUTPUT_ENCODING,process.env.AWS_CLI_FILE_ENCODING],previous)
})

test('import CLI classifies child and output failures without copying stderr or payloads', async t => {
  const cases = [
    ["'charmap' codec can't encode characters", 'CONTROL_IMPORT_AWS_ENCODING'],
    ['unrelated failure with fixture-secret', 'CONTROL_IMPORT_AWS_CLI_FAILED'],
    ['Read timeout on endpoint URL','CONTROL_IMPORT_AWS_NETWORK_TIMEOUT'],
    [JSON.stringify({ Code:'ExpiredTokenException',Message:'fixture-secret' }),'AWS_LOGIN_REQUIRED'],
    [JSON.stringify({ Code:'AccessDeniedException',Message:'fixture-secret' }),'AccessDeniedException'],
  ]
  for (const [stderr,expected] of cases) await t.test(expected,async () => {
    const raw = createControlImportAwsRequest({ ...config, run:async () => { throw Object.assign(Error('fixture-secret'),{ code:255, stderr:Buffer.from(stderr) }) } })
    await assert.rejects(guardImportAws(raw,{pause:async()=>{}})('dynamodb','get-item',{}),error=>{
      assert.equal(error.message,expected)
      assert.equal(error.awsDiagnostic.exitCode,255)
      assert.equal(error.awsDiagnostic.operation,'dynamodb:get-item')
      assert.doesNotMatch(JSON.stringify(error),/fixture-secret/)
      return true
    })
  })
  for (const [failure,expected] of [
    [{stdout:Buffer.from('{"bad":')},'CONTROL_IMPORT_AWS_JSON_INVALID'],
    [{stdout:Buffer.from([0xc3,0x28])},'CONTROL_IMPORT_AWS_ENCODING'],
    [Object.assign(Error('oversize'),{code:'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'}),'CONTROL_IMPORT_AWS_RESPONSE_TOO_LARGE'],
  ]) await t.test(expected,async () => {
    const request=createControlImportAwsRequest({...config,run:async()=>{ if (failure instanceof Error) throw failure; return failure }})
    await assert.rejects(request('dynamodb','get-item'),{message:expected})
  })
})

test('import GetItem accepts explicit absence and rejects empty or invalid CLI output', async () => {
  let stdout = Buffer.from('{"Item":null}')
  const request = createControlImportAwsRequest({ ...config, run:async (file,args) => {
    const query = args.indexOf('--query')
    if (args[0] === 'dynamodb' && args[1] === 'get-item') assert.equal(args[query+1],'{Item:Item}')
    else assert.equal(query,-1)
    return { stdout }
  } })
  assert.deepEqual(await request('dynamodb','get-item'),{ Item:null })
  for (const [body,transportFailure] of [['','EMPTY_STDOUT'], ['{}','INVALID_GET_ITEM_SHAPE'], ['null','INVALID_GET_ITEM_SHAPE'],
    ['{"Item":[]}','INVALID_GET_ITEM_SHAPE'], ['{"Item":"unexpected"}','INVALID_GET_ITEM_SHAPE'], ['{"Item":','INVALID_JSON']]) {
    stdout = Buffer.from(body)
    await assert.rejects(request('dynamodb','get-item'),{ message:'CONTROL_IMPORT_AWS_JSON_INVALID', exitCode:0, transportFailure })
  }
  stdout = Buffer.alloc(0)
  await assert.rejects(request('ec2','describe-vpcs'),{ message:'CONTROL_IMPORT_AWS_JSON_INVALID', exitCode:0 })
})

test('installed AWS CLI verifies empty DynamoDB GetItem and CP1252 conversion against localhost', { timeout:90000 }, async t => {
  if (process.platform !== 'win32' && process.env.TECHLONG_TEST_AWS_CLI_LOOPBACK !== '1') return t.skip('Windows CLI encoding fixture')
  const directory = await mkdtemp(join(tmpdir(),'control-import-cli-'))
  t.after(()=>rm(directory,{recursive:true,force:true}))
  const regionConfig = join(directory,'aws-config')
  const credentials = join(directory,'aws-credentials')
  await writeFile(regionConfig,'[profile offline-import]\nregion = ca-central-1\n','utf8')
  await writeFile(credentials,'','utf8')
  const text = unicode.repeat(5800)
  const records = new Map([['english','ASCII fixture'],['unicode',text],['固定キー😀',text],['transfer','temporary result'],['lock','coordination owner']])
  let received
  const server = createServer(async (req,res)=>{
    const chunks=[]
    for await(const part of req) chunks.push(part)
    received=JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const key = received.Key.operationKey.S
    if (req.headers['x-amz-target'] === 'DynamoDB_20120810.DeleteItem') records.delete(key)
    const body = records.has(key) ? { Item:{ payload:{ S:records.get(key) } } } : {}
    res.writeHead(200,{'content-type':'application/x-amz-json-1.0','x-amzn-requestid':'synthetic-localhost'})
    res.end(JSON.stringify(body))
  })
  await new Promise((resolve,reject)=>{ server.once('error',reject); server.listen(0,'127.0.0.1',resolve) })
  t.after(()=>new Promise(resolve=>server.close(resolve)))
  const endpoint = 'http://127.0.0.1:' + server.address().port
  const offline = (file,args,options)=>exec(file,[...args,'--endpoint-url',endpoint,'--no-sign-request'],{
    ...options,env:{...options.env,AWS_CONFIG_FILE:regionConfig,AWS_SHARED_CREDENTIALS_FILE:credentials,
      AWS_EC2_METADATA_DISABLED:'true', AWS_MAX_ATTEMPTS:'1', PYTHONIOENCODING:'cp1252', NO_PROXY:'127.0.0.1,localhost'},
  })
  const get = key=>({ TableName:'offline-dynamodb-fixture',Key:{operationKey:{S:key}},ConsistentRead:true })
  const legacy = key => {
    const env={...process.env}
    delete env.AWS_CLI_OUTPUT_ENCODING
    delete env.AWS_CLI_FILE_ENCODING
    return offline('aws',['dynamodb','get-item','--profile',config.profile,'--region',config.region,'--output','json',
      '--no-cli-pager','--cli-input-json',JSON.stringify(get(key))],{env,encoding:'buffer',timeout:12000,maxBuffer:1024*1024})
  }
  assert.equal(JSON.parse((await legacy('english')).stdout).Item.payload.S,'ASCII fixture')
  const rawMissing = await legacy('missing')
  assert.equal(rawMissing.stdout.length,0)
  let previous
  await assert.rejects(legacy('unicode'),error=>{
    previous={code:error.code,charmap:/charmap.*can't encode/i.test(error.stderr.toString('utf8'))}
    return previous.code === 255 && previous.charmap
  })
  let projectedOutput
  const request=createControlImportAwsRequest({...config,run:async (...args)=>{
    const output = await offline(...args)
    projectedOutput = output.stdout
    return output
  }})
  assert.equal((await request('dynamodb','get-item',get('english'))).Item.payload.S,'ASCII fixture')
  const result=await request('dynamodb','get-item',get('固定キー😀'))
  assert.equal(result.Item.payload.S,text)
  assert.deepEqual(received,get('固定キー😀'))
  assert.deepEqual(await request('dynamodb','get-item',get('missing')),{ Item:null })
  assert.deepEqual(received,get('missing'))
  const projectedMissing = JSON.stringify(JSON.parse(projectedOutput))
  for (const key of ['transfer','lock']) {
    const { ConsistentRead, ...identity } = get(key)
    assert.ok(records.has(key))
    await request('dynamodb','delete-item',identity)
    assert.deepEqual(received,identity)
    assert.deepEqual(await request('dynamodb','get-item',{ ...identity, ConsistentRead }),{ Item:null })
    assert.deepEqual(received,get(key))
  }
  t.diagnostic(`localhost absent GetItem, HTTP body {} both times: before exit 0 stdout ${rawMissing.stdout.length} bytes; after exit 0 stdout ${projectedMissing}; transfer and lock deletion confirmed by ConsistentRead.`)
  t.diagnostic(`localhost CLI, CP1252 ASCII exit 0; CP1252 Unicode exit ${previous.code}: charmap codec can't encode characters; UTF-8 exit 0; exact sample ${JSON.stringify(unicode)}; payload ${Buffer.byteLength(text)} UTF-8 bytes; Unicode file input matched.`)
})
