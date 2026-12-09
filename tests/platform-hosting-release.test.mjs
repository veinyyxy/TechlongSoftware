import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {load} from 'js-yaml';
import {imageReceipt,verifyReceipt,main} from '../ops/platform-hosting-v1/image-artifact.mjs';
import {lockedImageFoundation,IMAGE_FOUNDATION as S} from '../ops/platform-hosting-v1/image-foundation.mjs';
import {WEB_DATABASE_PROFILE as D,WEB_DATABASE_CATALOG_SQL} from '../ops/platform-hosting-v1/database-profile.mjs';
import {checkCandidateScan,scanCandidate} from '../ops/platform-hosting-v1/security-scan.mjs';
import {platformReplayDockerfile,preparePlatformReplay} from '../ops/platform-hosting-v1/replay-inputs.mjs';
const context={CI:'true',GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:'veinyyxy/TechlongSoftware',GITHUB_EVENT_NAME:'push',
  GITHUB_REF:'refs/heads/main',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:'a'.repeat(40),GITHUB_RUN_ID:'123456789'};
const inspect=[{Id:'sha256:'+'b'.repeat(64),Os:'linux',Architecture:'amd64',Config:{User:'node',WorkingDir:'/app',
  Cmd:['node','ops/platform-hosting-v1/start.mjs'],Entrypoint:['docker-entrypoint.sh'],
  Env:['PATH=/usr/bin','NODE_VERSION=24.18.0','YARN_VERSION=1.22.22','NODE_ENV=production','PORT=3000'],Volumes:null,OnBuild:null}}];
const archive={bytes:42,sha256:'c'.repeat(64)};
const expected={sourceCommit:context.GITHUB_SHA,runId:context.GITHUB_RUN_ID};
test('receipt binds exact image config, archive bytes, push source and first run',()=>{
  const r=imageReceipt(inspect,archive,context);assert.equal(r.imageConfigDigest,inspect[0].Id);
  assert.equal(verifyReceipt(r,archive,expected).registryManifestVerified,false);
  for(const field of ['GITHUB_REPOSITORY','GITHUB_EVENT_NAME','GITHUB_REF','GITHUB_RUN_ATTEMPT','GITHUB_SHA','GITHUB_RUN_ID','CI','GITHUB_ACTIONS'])
    assert.throws(()=>imageReceipt(inspect,archive,{...context,[field]:'unapproved'}));
});
test('private environment, root, alternate command, architecture and injected startup refuse artifact export',()=>{
  const configs=[{User:'root'},{WorkingDir:'/other'},{Cmd:['sh']},{Entrypoint:['sh']},{Volumes:{'/private':{}}},
    {OnBuild:['unreviewed']},{Env:[...inspect[0].Config.Env,'DATABASE_URL=synthetic-private']},
    {Env:[...inspect[0].Config.Env,'NODE_OPTIONS=synthetic-private']},
    {Env:[...inspect[0].Config.Env,'PORT=3100']}];
  for(const config of configs){const i=structuredClone(inspect);Object.assign(i[0].Config,config);assert.throws(()=>imageReceipt(i,archive,context));}
  for(const delta of [{Os:'windows'},{Architecture:'arm64'},{Id:'not-a-digest'}])assert.throws(()=>imageReceipt([{...inspect[0],...delta}],archive,context));
  assert.throws(()=>imageReceipt([],archive,context));
});
test('no self-approved receipt, changed bytes, oversized archive, source/run substitution or extra keys',()=>{
  const r=imageReceipt(inspect,archive,context);
  for(const delta of [{sourceCommit:'d'.repeat(40)},{runId:'987654321'},{runAttempt:2},{archiveSha256:'d'.repeat(64)},
    {archiveBytes:43},{archiveFile:'../private.env'},{approved:true}])assert.throws(()=>verifyReceipt({...r,...delta},archive,expected));
  assert.throws(()=>verifyReceipt(r,{...archive,bytes:0},expected));
  assert.throws(()=>imageReceipt(inspect,{...archive,bytes:1610612736},context));
  assert.throws(()=>verifyReceipt(r,archive,{...expected,runId:'987654321'}));
});
test('real seal/verify CLI core creates exclusive receipts and detects changed local bytes without cloud access',async t=>{
  const prefix=path.join(tmpdir(),'techlong-image-artifact-test-'),dir=await mkdtemp(prefix);
  t.after(async()=>{assert(dir.startsWith(prefix)&&path.dirname(dir)===path.resolve(tmpdir()));await rm(dir,{recursive:true,force:true});});
  await writeFile(path.join(dir,'image.tar.gz'),'synthetic fixture bytes, not a real image');
  await writeFile(path.join(dir,'image-inspect.json'),JSON.stringify(inspect));
  const r=await main(['seal',dir],context);assert.equal(r.registryManifestVerified,false);
  const v=await main(['verify',dir,context.GITHUB_SHA,context.GITHUB_RUN_ID],{});assert.deepEqual(v,r);
  const receipt=await readFile(path.join(dir,'image-receipt.json'));
  assert((await readFile(path.join(dir,'SHA256SUMS'),'utf8')).includes(createHash('sha256').update(receipt).digest('hex')));
  await assert.rejects(main(['seal',dir],context),/EEXIST/);
  await writeFile(path.join(dir,'image.tar.gz'),'changed');
  await assert.rejects(main(['verify',dir,context.GITHUB_SHA,context.GITHUB_RUN_ID],{}),/RECEIPT/);
  await assert.rejects(main(['deploy',dir],context),/ARGUMENTS/);
});
test('foundation creates exactly independent ECR, boundary and publisher with deny-all trust and retained images',()=>{
  const t=lockedImageFoundation(),r=t.Resources;assert.deepEqual(Object.keys(r),['PlatformWebRepository','PlatformImageBoundary','PlatformImagePublisher']);
  assert.equal(t.Parameters,undefined);assert.equal(t.Metadata.executionApproved,false);
  const repo=r.PlatformWebRepository;assert.equal(repo.Properties.RepositoryName,S.repository);
  assert.equal(repo.DeletionPolicy,'Retain');assert.equal(repo.UpdateReplacePolicy,'Retain');assert.equal(repo.Properties.EmptyOnDelete,false);
  assert.equal(repo.Properties.ImageTagMutability,'IMMUTABLE');assert.equal(repo.Properties.ImageScanningConfiguration.ScanOnPush,true);
  assert.equal(repo.Properties.EncryptionConfiguration.EncryptionType,'AES256');assert.equal(repo.Properties.LifecyclePolicy,undefined);
  const role=r.PlatformImagePublisher.Properties;assert.deepEqual(role.PermissionsBoundary,{Ref:'PlatformImageBoundary'});
  assert(role.AssumeRolePolicyDocument.Statement.every(s=>s.Effect==='Deny'));assert.equal(role.RoleName,S.role);
  assert.equal(role.ManagedPolicyArns,undefined);assert.equal(role.Policies.length,1);
});
test('boundary and inline permit only repository-scoped push/read, no IAM/CFN/ECS/Secret/delete escalation',()=>{
  const r=lockedImageFoundation().Resources,p=r.PlatformImageBoundary.Properties.PolicyDocument;
  assert.deepEqual(r.PlatformImagePublisher.Properties.Policies[0].PolicyDocument,p);
  const [auth,repo]=p.Statement;assert.deepEqual(auth.Action,['ecr:GetAuthorizationToken']);assert.equal(auth.Resource,'*');
  assert.deepEqual(auth.Condition,{StringEquals:{'aws:RequestedRegion':S.region}});
  assert.equal(repo.Resource,`arn:aws:ecr:${S.region}:${S.account}:repository/${S.repository}`);
  assert(repo.Action.every(a=>/^ecr:(BatchCheckLayerAvailability|InitiateLayerUpload|UploadLayerPart|CompleteLayerUpload|PutImage|BatchGetImage|GetDownloadUrlForLayer|DescribeImages|DescribeRepositories|DescribeImageScanFindings)$/.test(a)));
  assert.doesNotMatch(JSON.stringify(p),/iam:|cloudformation:|ecs:|secretsmanager:|Delete|Create|\"ecr:\*\"/);
  r.PlatformImagePublisher.Properties.Policies[0].PolicyDocument.Statement[0].Action.push('synthetic-mutation');
  assert.equal(p.Statement[0].Action.length,1);assert.equal(lockedImageFoundation().Resources.PlatformImagePublisher.Properties.Policies[0].PolicyDocument.Statement[0].Action.length,1);
});
test('acceptance database profile allows only session writes and lock counters, never passwords/business/authority',()=>{
  assert.equal(D.installed,false);assert.equal(D.catalogVerified,false);assert.equal(D.rowIsolation,false);
  assert.deepEqual(D.credentialsUpdateColumns,['failed_attempts','locked_until','updated_at']);
  assert.deepEqual(D.sessionPrivileges,['SELECT','INSERT','DELETE']);
  assert(D.credentialsSelectColumns.includes('password_hash'));
  assert(!D.selectTables.some(n=>/authority|control_v|compensation|tenant_resource|cleanup|invitation/.test(n)));
  assert.equal(new Set(D.selectTables).size,D.selectTables.length);
});
test('proposed read tables actually exist in tracked schema/migrations; catalog query is metadata-only',async()=>{
  const schema=await readFile(new URL('../db/postgres-schema.sql',import.meta.url),'utf8');
  const migrations=await Promise.all(['0002_app_instance_deployment_planning.sql','0003_deployment_execution_foundation.sql'].map(n=>readFile(new URL('../db/postgres-migrations/'+n,import.meta.url),'utf8')));
  for(const table of D.selectTables)assert.match([schema,...migrations].join('\n'),new RegExp('CREATE TABLE (?:IF NOT EXISTS )?'+table+'\\s*\\('));
  assert.match(WEB_DATABASE_CATALOG_SQL,/transaction_read_only/);
  assert.doesNotMatch(WEB_DATABASE_CATALOG_SQL,/\b(?:INSERT|UPDATE|DELETE|GRANT|REVOKE|ALTER|CREATE|DROP|CALL|DO)\b|rolpassword|prosrc|FROM public\./i);
  assert.match(WEB_DATABASE_CATALOG_SQL,/pg_roles/);assert.match(WEB_DATABASE_CATALOG_SQL,/pg_auth_members/);
});
test('first main push uploads the legacy archive only with explicit private visibility and always retains scan evidence',async()=>{
  const w=load(await readFile(new URL('../.github/workflows/platform-hosting-candidate.yml',import.meta.url),'utf8'));
  assert.deepEqual(w.permissions,{contents:'read'});assert.equal(w.jobs.candidate.environment,undefined);
  const exportStep=w.jobs.candidate.steps.find(s=>s.name?.startsWith('Export the checked'));
  assert.match(exportStep.if,/github.run_attempt == 1/);assert.match(exportStep.if,/github.event_name == 'push'/);
  const uploads=w.jobs.candidate.steps.filter(s=>s.uses?.startsWith('actions/upload-artifact@'));
  assert.equal(uploads.length,3);
  const upload=uploads.find(s=>s.with.name.startsWith('platform-web-image-'));
  const scanEvidence=uploads.find(s=>s.with.name.startsWith('platform-web-security-'));
  assert.equal(upload.if,"github.event_name == 'push' && github.ref == 'refs/heads/main' && github.run_attempt == 1 && "
    + "github.event.repository.visibility == 'private' && toJSON(github.event.repository.private) == 'true'");
  assert.match(upload.with.name,/^platform-web-image-/);
  assert.equal(upload.with['retention-days'],3);assert.equal(upload.with.overwrite,false);
  assert.deepEqual(upload.with.path.trim().split('\n').map(x=>x.split('/').at(-1)),['image.tar.gz','image-receipt.json','SHA256SUMS']);
  assert.equal(scanEvidence.if,"always() && github.event_name == 'push' && github.ref == 'refs/heads/main' && github.run_attempt == 1");
  assert.equal(scanEvidence.with.path,'${{ runner.temp }}/platform-web-image/os-scan-summary.json');
  assert.doesNotMatch(w.jobs.candidate.steps.map(s=>s.run??'').join('\n'),/docker push|configure-aws|aws ecr|id-token|secrets\./);
});

test('manual OCI evidence gates one build and uploads only explicit manifest and receipt files',async()=>{
  const w=load(await readFile(new URL('../.github/workflows/platform-hosting-candidate.yml',import.meta.url),'utf8'));
  const job=w.jobs.candidate;
  const inputs=w.on.workflow_dispatch.inputs;
  assert.deepEqual(Object.keys(inputs),['oci_evidence','buildkit_image','replay_inputs_sha256','replay_materials_only','replay_carrier_sha256']);
  assert.equal(inputs.oci_evidence.type,'boolean');
  assert.equal(inputs.oci_evidence.default,false);
  assert.equal(inputs.buildkit_image.type,'string');
  assert.equal(inputs.replay_inputs_sha256.type,'string');
  assert.equal(inputs.replay_materials_only.type,'boolean');
  assert.equal(inputs.replay_materials_only.default,false);
  assert.equal(inputs.replay_carrier_sha256.type,'string');
  assert.equal(job.if,"github.event_name != 'workflow_dispatch' || (inputs.oci_evidence && !inputs.replay_materials_only)");
  assert.equal(job.env.OCI_EVIDENCE,"${{ github.event_name == 'workflow_dispatch' && inputs.oci_evidence }}");
  const guard=job.steps.find(s=>s.name?.startsWith('Validate the manual'));
  assert.equal(guard.if,"env.OCI_EVIDENCE == 'true'");
  for(const part of ['veinyyxy/TechlongSoftware','refs/heads/main','"$GITHUB_RUN_ATTEMPT" = 1',
    'moby/buildkit@sha256:a521fc1fd903a46c611c733dd692548512232fba2e0386d6055846a903d05a71','REPLAY_INPUTS_SHA256','REPLAY_CARRIER_SHA256']){
    assert(guard.run.includes(part));
  }
  const build=job.steps.find(s=>s.name?.startsWith('Build exact tracked sources')).run;
  assert.equal(build.match(/locked_docker buildx build/g)?.length,1);
  for(const part of ['--platform linux/amd64','type=oci,dest=$layout,tar=false','type=docker,dest=',
    '--provenance=false --sbom=false','docker load --input','first-open-ecr-oci-evidence.mjs inspect','OCI_RUNTIME_IMAGE=',
    't42-replay-inputs','git show -s --format=%ct "$GITHUB_SHA"','--build-arg "SOURCE_DATE_EPOCH=$source_epoch"',
    '--no-cache --network none','buildkitConfigDigest','buildx rm --force','compression-level=6',
    'rewrite-timestamp=true','--build-context "replay-inputs=$replay_inputs/platform"']){
    assert(build.includes(part));
  }
  const loader=build.indexOf('t42-replay-carrier.mjs platform ops/platform-hosting-v1/t42-replay-carrier.json');
  const prepare=build.indexOf('ops/platform-hosting-v1/replay-inputs.mjs');
  assert(loader>build.indexOf('if [[ "$OCI_EVIDENCE" != '));
  assert(loader<prepare&&prepare<build.indexOf('install -m 0555'));
  const hostChecks=job.steps.filter(s=>s.run?.startsWith('npm ci')||s.name?.startsWith('Hosting contracts')||s.name?.startsWith('Typecheck'));
  assert.equal(hostChecks.length,4);
  assert(hostChecks.every(step=>step.if==="env.OCI_EVIDENCE != 'true'"));
  const smokeSteps=job.steps.filter(s=>s.run?.includes('docker run'));
  assert.equal(smokeSteps.length,3);
  for(const step of smokeSteps)assert.match(step.run,/--network none.*OCI_RUNTIME_IMAGE/);
  const scan=job.steps.find(s=>s.name?.startsWith('Fresh OS HIGH'));
  assert.match(scan.run,/checkCandidateScan\(report, db, imageConfigDigest\)/);
  assert.match(scan.run,/first-open-ecr-oci-evidence\.mjs inspect/);
  assert.equal(scan.id,'os_scan');
  assert.equal(scan['continue-on-error'],undefined);
  const seal=job.steps.find(s=>s.name?.startsWith('Seal exact OCI manifest'));
  assert.match(seal.run,/first-open-ecr-oci-evidence\.mjs record/);
  assert.match(seal.run,/replayInputsSha256: createHash\('sha256'\)\.update\(replayInputs\)/);
  assert.match(seal.if,/!cancelled\(\).*steps\.os_scan\.outcome == 'failure'/);
  const upload=job.steps.find(s=>s.with?.name?.startsWith('platform-web-oci-evidence-'));
  assert.equal(upload.if,"${{ !cancelled() && steps.oci_record.outcome == 'success' }}");
  assert.equal(upload.with['if-no-files-found'],'error');
  assert.deepEqual(upload.with.path.trim().split('\n').map(p=>p.split('/').at(-1)),[
    'oci-manifest.json','oci-receipt.json','os-scan.json','os-scan-summary.json','self-check.json','replay-inputs.json',
  ]);
  assert(job.steps.indexOf(scan)<job.steps.indexOf(seal));
  assert(job.steps.indexOf(seal)<job.steps.indexOf(upload));
});

test('materials-only dispatch verifies the same Git archive and carrier before producing one receipt',async()=>{
  const w=load(await readFile(new URL('../.github/workflows/platform-hosting-candidate.yml',import.meta.url),'utf8'));
  const job=w.jobs['replay-materials'];
  assert.equal(job.if,"github.event_name == 'workflow_dispatch' && inputs.replay_materials_only && !inputs.oci_evidence");
  assert.equal(job['runs-on'],'ubuntu-24.04');
  assert.equal(job['timeout-minutes'],10);
  assert.equal(job.environment,undefined);
  assert.deepEqual(w.permissions,{contents:'read'});
  const verify=job.steps.find(s=>s.name?.startsWith('Verify the exact'));
  assert.match(verify.run,/git get-tar-commit-id/);
  assert.match(verify.run,/replay_inputs="\$RUNNER_TEMP\/t42-replay-inputs"/);
  const loadCarrier=verify.run.indexOf('t42-replay-carrier.mjs platform ops/platform-hosting-v1/t42-replay-carrier.json');
  const verifyInputs=verify.run.indexOf('ops/platform-hosting-v1/replay-inputs.mjs');
  assert(loadCarrier>=0&&loadCarrier<verifyInputs);
  assert.match(verify.run,/intake\.materialsSha256, inputs\.materialsManifestSha256/);
  assert.match(verify.run,/imageBuilds: 0,\s*osScans: 0/);
  assert.doesNotMatch(job.steps.map(step=>step.run??'').join('\n'),/docker (?:build|run|load)|buildx (?:create|build)|\btrivy\b|configure-aws|secrets\./);
  const uploads=job.steps.filter(step=>step.uses?.startsWith('actions/upload-artifact@'));
  assert.equal(uploads.length,1);
  assert.equal(uploads[0].with.path,'${{ runner.temp }}/platform-replay-materials-proof/materials-preflight.json');
});

test('the fixed replay recipe refuses altered install points and absent runner inputs',async()=>{
  const tracked=await readFile(new URL('../ops/platform-hosting-v1/Dockerfile',import.meta.url),'utf8');
  const recipe=platformReplayDockerfile(tracked);
  assert.equal(recipe.match(/apk --no-network --repositories-file/g)?.length,2);
  assert.equal(recipe.match(/npm ci --offline --cache/g)?.length,2);
  assert.match(recipe,/source=fonts,target=\/app\/\.vinext\/fonts,ro node/);
  assert.match(recipe,/^ARG SOURCE_DATE_EPOCH$/m);
  assert.match(recipe,/^CMD \["node", "ops\/platform-hosting-v1\/start\.mjs"\]$/m);
  assert.doesNotMatch(recipe,/^RUN npm ci|apk --allow-untrusted|^#\s*syntax\s*=/m);
  assert.throws(()=>platformReplayDockerfile(`${tracked}\nRUN apk upgrade --no-cache\n`),/REPLAY_DOCKERFILE_CONTRACT/);
  const missing=await mkdtemp(path.join(tmpdir(),'platform-replay-missing-'));
  try{
    await assert.rejects(()=>preparePlatformReplay({sourcePath:fileURLToPath(new URL('../',import.meta.url)),stagingPath:missing,
      outputPath:missing,sourceCommit:'1'.repeat(40),sourceDateEpoch:'1795878842',materialSha:'2'.repeat(64)}),/ENOENT/);
  }finally{
    await rmdir(missing);
  }
});

function scanned(){return {report:{ArtifactName:inspect[0].Id,ArtifactType:'container_image',
  Metadata:{ImageID:inspect[0].Id,OS:{Family:'alpine',Name:'3.24.2',EOSL:false}},
  Results:[{Class:'os-pkgs',Packages:Array.from({length:15},(_,i)=>({Name:'synthetic-'+i})),Vulnerabilities:[]}]},
  db:{Version:2,UpdatedAt:'2026-10-21T22:00:00Z'}};}
const scanNow=Date.parse('2026-10-21T23:00:00Z');
test('new Alpine candidate requires exact image, OS inventory, supported release and fresh scanner database',()=>{
  let s=scanned();assert.equal(checkCandidateScan(s.report,s.db,inspect[0].Id,scanNow).outcome,'OS_HIGH_CRITICAL_ZERO');
  for(const change of [s=>{s.report.Metadata.ImageID='sha256:'+'a'.repeat(64);},s=>{s.report.ArtifactName='other';},
    s=>{s.report.Metadata.OS.Family='debian';},s=>{s.report.Metadata.OS.Name='3.23';},s=>{s.report.Metadata.OS.EOSL=true;},
    s=>{s.report.Results=[];},s=>{s.report.Results[0].Packages=[];},s=>{s.db.UpdatedAt='invalid';},
    s=>{s.db.UpdatedAt='2026-10-19T00:00:00Z';},s=>{s.db.UpdatedAt='2026-10-22T00:00:00Z';}]){
    s=scanned();change(s);assert.throws(()=>checkCandidateScan(s.report,s.db,inspect[0].Id,scanNow));
  }
});
test('candidate scan saves failure evidence exclusively and refuses credential-bearing callers before reading files',async t=>{
  const prefix=path.join(tmpdir(),'techlong-scan-test-'),dir=await mkdtemp(prefix);
  t.after(()=>{assert(dir.startsWith(prefix)&&path.dirname(dir)===path.resolve(tmpdir()));return rm(dir,{recursive:true,force:true});});
  const {mkdir}=await import('node:fs/promises');await mkdir(path.join(dir,'db'));
  const s=scanned();s.db.UpdatedAt=new Date().toISOString();s.report.Results[0].Vulnerabilities=[{Severity:'HIGH',PkgName:'synthetic'}];
  await writeFile(path.join(dir,'image-inspect.json'),JSON.stringify(inspect));
  await writeFile(path.join(dir,'image-receipt.json'),JSON.stringify(imageReceipt(inspect,archive,context)));
  await writeFile(path.join(dir,'os-scan.json'),JSON.stringify(s.report));
  await writeFile(path.join(dir,'db/metadata.json'),JSON.stringify(s.db));await writeFile(path.join(dir,'db/trivy.db'),'synthetic DB bytes');
  await assert.rejects(scanCandidate(dir,dir,{...context,AWS_PROFILE:'synthetic'}),/CREDENTIAL_OR_OVERRIDE/);
  await assert.rejects(scanCandidate(dir,dir,context),/SECURITY_SCAN_FINDINGS/);
  const bytes=await readFile(path.join(dir,'os-scan-summary.json'),'utf8');assert.equal(JSON.parse(bytes).outcome,'HIGH_CRITICAL_FINDINGS');
  await assert.rejects(scanCandidate(dir,dir,context),/EEXIST/);assert.equal(await readFile(path.join(dir,'os-scan-summary.json'),'utf8'),bytes);
});
test('unfixed HIGH and CRITICAL remain blocking, without ignoring or asserting application exploitability',()=>{
  const s=scanned();s.report.Results[0].Vulnerabilities=[{VulnerabilityID:'CVE-synthetic',PkgName:'synthetic',InstalledVersion:'1',Severity:'HIGH'},
    {VulnerabilityID:'CVE-synthetic-critical',PkgName:'synthetic',InstalledVersion:'1',FixedVersion:'2',Severity:'CRITICAL'}];
  const r=checkCandidateScan(s.report,s.db,inspect[0].Id,scanNow);
  assert.equal(r.outcome,'HIGH_CRITICAL_FINDINGS');assert.deepEqual(r.findingSeverityCounts,{HIGH:1,CRITICAL:1});
  assert.equal(r.findings[0].fixedVersion,null);assert.equal(r.ignoreUnfixedAllowed,false);
  s.report.Results[0].Vulnerabilities=[{Severity:'LOW'}];assert.throws(()=>checkCandidateScan(s.report,s.db,inspect[0].Id,scanNow));
});
test('producer scans sealed exact image before upload, keeps evidence on failure and has no security bypass',async()=>{
  const text=await readFile(new URL('../.github/workflows/platform-hosting-candidate.yml',import.meta.url),'utf8'),w=load(text),steps=w.jobs.candidate.steps;
  const scanIndex=steps.findIndex(s=>s.name?.startsWith('Fresh OS HIGH'));
  const imageUpload=steps.findIndex(s=>s.uses?.startsWith('actions/upload-artifact'));
  assert(scanIndex>0&&scanIndex<imageUpload);assert.match(steps[scanIndex].if,/github.run_attempt == 1/);
  const scan=steps[scanIndex].run;
  for(const value of ['env -i','--list-all-pkgs','--ignorefile','security-scan.mjs','test "$scan_exit" -eq 0'])assert(scan.includes(value));
  assert.doesNotMatch(scan,/ignore-unfixed|skip-db-update|skip-files|skip-dirs|\.trivyignore|\.env/);
  assert.match(steps.at(-1).if,/always\(\)/);assert.match(steps.at(-1).with.path,/os-scan-summary\.json$/);
});
