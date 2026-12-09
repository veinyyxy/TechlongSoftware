import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { projectFirstOpenSharedTrialListImportsResult } from './first-open-shared-trial-list-imports-proof.mjs';

export const firstOpenSharedTrialProfile = Object.freeze({
  profile: 'techlong-sandbox-user',
  region: 'ca-central-1',
  accountId: '402010193138',
  principalArn: 'arn:aws:iam::402010193138:user/techlong-sandbox-dev',
  principalUserId: 'AIDAV3GNMXTZEO7SHLC2X',
  awsPath: 'D:/Amazon/AWSCLIV2/aws.exe',
});

const { profile, region, accountId, principalArn, principalUserId, awsPath } = firstOpenSharedTrialProfile;
export const firstOpenSharedTrialProfileConfig = `[profile ${profile}]\nregion = ${region}\nlogin_session = ${principalArn}\n`;

const actions = {
  acm: ['describe-certificate'],
  cloudformation: [
    'create-change-set', 'describe-change-set', 'describe-stack-events', 'describe-stacks', 'execute-change-set',
    'get-template', 'list-change-sets', 'list-imports', 'list-stack-resources',
  ],
  cloudtrail: ['lookup-events'],
  ec2: [
    'authorize-security-group-egress', 'authorize-security-group-ingress', 'create-security-group',
    'delete-security-group', 'describe-internet-gateways', 'describe-network-acls', 'describe-network-interfaces',
    'describe-route-tables', 'describe-security-group-rules', 'describe-security-groups', 'describe-subnets',
    'describe-vpc-attribute', 'describe-vpc-endpoints', 'describe-vpcs', 'revoke-security-group-egress',
    'revoke-security-group-ingress',
  ],
  elbv2: ['describe-load-balancers', 'describe-trust-stores'],
  iam: ['get-role', 'simulate-principal-policy'],
  kms: ['describe-key', 'get-key-policy'],
  rds: [
    'describe-db-instance-automated-backups', 'describe-db-instances', 'describe-db-parameter-groups',
    'describe-db-snapshots', 'describe-db-subnet-groups', 'describe-orderable-db-instance-options',
  ],
  secretsmanager: ['describe-secret'],
  sts: ['get-caller-identity'],
};
const retentionReadActions = {
  cloudformation: ['get-stack-policy'],
  ec2: ['describe-security-group-references', 'describe-security-group-vpc-associations'],
  rds: ['describe-db-clusters'],
};
const sha256 = value => createHash('sha256').update(value).digest('hex');
const originalModelDirectory = fileURLToPath(new URL('./aws-cli-models/', import.meta.url));
const originalModelFile = path.join(originalModelDirectory, 't42-stack-original', '2010-05-15', 'service-2.json');
const originalModelSha256 = '2f9538e826c892a1eac29d47b3c1c43cb23bb02d8dc1b8abed3b20162ec586f4';
const originalEndpoint = 'https://cloudformation.ca-central-1.amazonaws.com';
const originalChangeSet = /^arn:aws:cloudformation:ca-central-1:402010193138:changeSet\/t42p-\d{8}-\d{4}-(?:forward|disarm|retire)\/[a-f0-9-]{36}$/;
const retentionStack = 'arn:aws:cloudformation:ca-central-1:402010193138:stack/techlong-sandbox-platform-hosting-v1/c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7';
const retentionChangeSet = /^arn:aws:cloudformation:ca-central-1:402010193138:changeSet\/t42p-20261130-1153-residue-(?:arm|cleanup)\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const paginationParameter = /^(NextToken|StartingToken|PaginationConfig|Marker)$/i;
const retentionRecoveryPages = {
  'ec2:describe-security-group-vpc-associations': {
    cursor: 'NextToken',
    selector: { Filters: [{ Name: 'group-id', Values: ['sg-020a6cfcbd895a476', 'sg-0d47b406e2e876d85', 'sg-03da8c35c2ec3afb2'] }], MaxResults: 1000 },
  },
  'rds:describe-db-instances': { cursor: 'Marker', selector: { MaxRecords: 100 } },
  'rds:describe-db-clusters': { cursor: 'Marker', selector: { MaxRecords: 100 } },
};
const validCursor = value => typeof value === 'string' && value.length > 0 && !value.includes('\0');
const signInModels = new URL('../../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/coverage-source/models/', import.meta.url);
const signInModelDigests = Object.freeze({
  'service-2.json': '0b1af5be521d4100752ae35635952db2ea7de9a5bb856574d0214398b350d013',
  'endpoint-rule-set-1.json': '854b1b7cb1694ead3648d61813902ae6b58b09486edd0e61cafbbccffee9d118',
});
const signInEndpoint = 'https://signin.ca-central-1.api.aws';
const signInSessionArn = /^arn:aws:signin:ca-central-1:402010193138:session\/[A-Za-z0-9._-]{1,150}$/;
// AWS CLI v2.36.19 LoginCredentialFetcher returns the existing cache above five minutes.
// https://github.com/aws/aws-cli/blob/2.36.19/awscli/botocore/credentials.py#L2296-L2364
const freshCliBinarySha256 = '9a6f94437fd0b7a4e6e0397106e48a559c98ef42ab196a96a65767366bd54649';
const loginCacheDirectory = userHome => path.join(userHome, '.aws', 'login', 'cache');
const fail = code => { throw new Error('T42_PROFILE_CLI_' + code); };

/** Look at cached identity metadata only. Credential values never leave this helper. */
export function readFirstOpenSharedTrialProfileSession({ userHome = homedir(), readFile = readFileSync } = {}) {
  if (!path.isAbsolute(userHome)) fail('CACHE_PATH');
  let session;
  try {
    const cacheFile = path.join(loginCacheDirectory(userHome), sha256(principalArn) + '.json');
    session = JSON.parse(readFile(cacheFile, 'utf8'));
  } catch {
    fail('CACHE_UNAVAILABLE');
  }
  const keyId = session?.accessToken?.accessKeyId;
  const expiresAt = Date.parse(session?.accessToken?.expiresAt);
  if (session?.accessToken?.accountId !== accountId ||
      !/^ASIA[A-Z0-9]{16,124}$/.test(keyId ?? '') || !Number.isFinite(expiresAt)) fail('CACHE_IDENTITY');
  return Object.freeze({
    generation: sha256(keyId),
    expiresAt,
    refreshPresent: typeof session.refreshToken === 'string' && session.refreshToken.length > 0,
  });
}

export function assertFirstOpenSharedTrialProfileIdentity(result) {
  if (result?.Account !== accountId || result.Arn !== principalArn || result.UserId !== principalUserId) {
    fail('IDENTITY_MISMATCH');
  }
  return { Account: accountId, Arn: principalArn, UserId: principalUserId };
}

function cliEnvironment(processEnv, configPath, userHome) {
  const osEnv = Object.fromEntries(Object.entries(processEnv)
    .filter(([key, value]) => /^(SystemRoot|WINDIR|TEMP|TMP)$/i.test(key) && typeof value === 'string'));
  return {
    ...osEnv,
    HOME: userHome,
    USERPROFILE: userHome,
    AWS_CONFIG_FILE: configPath,
    AWS_LOGIN_CACHE_DIRECTORY: loginCacheDirectory(userHome),
    AWS_SHARED_CREDENTIALS_FILE: 'NUL',
    BOTO_CONFIG: 'NUL',
    AWS_EC2_METADATA_DISABLED: 'true',
    AWS_MAX_ATTEMPTS: '1',
    AWS_RETRY_MODE: 'standard',
    AWS_PAGER: '',
    AWS_CLI_AUTO_PROMPT: 'off',
    AWS_CLI_HISTORY_ENABLED: 'false',
    AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true',
    AWS_USE_FIPS_ENDPOINT: 'false',
    AWS_USE_DUALSTACK_ENDPOINT: 'false',
  };
}

function verifyConfig(configPath) {
  let observed;
  try {
    observed = readFileSync(configPath);
  } catch {
    fail('CONFIG_UNAVAILABLE');
  }
  if (!observed.equals(Buffer.from(firstOpenSharedTrialProfileConfig))) fail('CONFIG_MISMATCH');
}

function verifyOriginalModel() {
  let observed;
  try {
    observed = readFileSync(originalModelFile, 'utf8').replaceAll('\r\n', '\n');
  } catch {
    fail('ORIGINAL_MODEL_UNAVAILABLE');
  }
  if (sha256(observed) !== originalModelSha256) fail('ORIGINAL_MODEL_MISMATCH');
}

function verifySignInModel() {
  for (const [name, expected] of Object.entries(signInModelDigests)) {
    let observed;
    try { observed = readFileSync(new URL(`signin/2023-01-01/${name}`, signInModels)); }
    catch { fail('SIGNIN_MODEL_UNAVAILABLE'); }
    if (sha256(observed) !== expected) fail('SIGNIN_MODEL_MISMATCH');
  }
}

export function verifyFirstOpenSharedTrialFreshCliBuild({ readFile = readFileSync } = {}) {
  let bytes;
  try { bytes = readFile(awsPath); } catch { fail('FRESH_BUILD_UNAVAILABLE'); }
  if (sha256(bytes) !== freshCliBinarySha256) fail('FRESH_BUILD_MISMATCH');
  return freshCliBinarySha256;
}

function removeRequest(directory, requestPath) {
  try {
    try {
      unlinkSync(requestPath);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    rmdirSync(directory);
  } catch {
    fail('LOCAL_CLEANUP_FAILED');
  }
}

/** Transport for already reviewed requests. The caller owns approval, phase and attempt accounting. */
export function createFirstOpenSharedTrialProfileCli({
  configPath, requestDirectory, userHome = homedir(), now = Date.now,
  spawn = spawnSync, processEnv = process.env, preserveOriginalTemplate = false, allowFreshSignInCoverage = false, requireFreshBuild = false,
  normalizeKnownExportZeroImports = false, authorizedImportedExports, allowRetentionDispositionReads = false,
  allowRetentionRecoveryContinuation = false, allowFinalRetentionAssociationPages = false,
}) {
  if (![configPath, requestDirectory, userHome].every(value => typeof value === 'string' && path.isAbsolute(value))) {
    fail('LOCAL_PATH');
  }
  verifyConfig(configPath);
  if (requireFreshBuild) verifyFirstOpenSharedTrialFreshCliBuild();
  if (typeof normalizeKnownExportZeroImports !== 'boolean' || (normalizeKnownExportZeroImports &&
      (!Array.isArray(authorizedImportedExports) || !authorizedImportedExports.length ||
        new Set(authorizedImportedExports).size !== authorizedImportedExports.length ||
        !authorizedImportedExports.every(name => typeof name === 'string' && /^TechlongSandboxPlatformFirstOpenSharedV1-[A-Za-z0-9]+$/.test(name))))) {
    fail('LIST_IMPORTS_SCOPE');
  }
  const knownExports = normalizeKnownExportZeroImports ? new Set(authorizedImportedExports) : null;
  const recoveryCursors = new Map();
  const allowRecoveryPages = allowRetentionDispositionReads === true && allowRetentionRecoveryContinuation === true;
  const env = cliEnvironment(processEnv, configPath, userHome);
  function remaining(deadlineMs) {
    const ms = Math.floor(deadlineMs - now());
    if (!Number.isFinite(ms) || ms < 1) fail('DEADLINE');
    return ms;
  }
  return function call({ service, action, parameters, deadlineMs }) {
    const useSignInModel = allowFreshSignInCoverage === true && service === 'signin' && action === 'get-session';
    const useListImportsProof = knownExports !== null && service === 'cloudformation' && action === 'list-imports';
    const useRetentionRead = allowRetentionDispositionReads === true && Object.hasOwn(retentionReadActions, service) &&
      retentionReadActions[service].includes(action);
    if (!useSignInModel && !useRetentionRead && (!Object.hasOwn(actions, service) || !actions[service].includes(action))) {
      fail('ACTION_OUTSIDE_SCOPE');
    }
    if (!parameters || Object.getPrototypeOf(parameters) !== Object.prototype) fail('PARAMETERS_OUTSIDE_SCOPE');
    const operation = `${service}:${action}`;
    const recoveryPage = allowRecoveryPages && Object.hasOwn(retentionRecoveryPages, operation) && retentionRecoveryPages[operation];
    const cursorKeys = Object.keys(parameters).filter(key => paginationParameter.test(key));
    const continuation = cursorKeys.length > 0;
    const previousPage = continuation ? recoveryCursors.get(operation) : undefined;
    if (continuation && (!recoveryPage || cursorKeys.length !== 1 || cursorKeys[0] !== recoveryPage.cursor ||
        !validCursor(parameters[recoveryPage.cursor]) || parameters[recoveryPage.cursor] !== previousPage?.cursor)) {
      fail('PARAMETERS_OUTSIDE_SCOPE');
    }
    const firstPage = recoveryPage && !continuation && isDeepStrictEqual(parameters, recoveryPage.selector);
    if (continuation) {
      const selector = { ...parameters };
      delete selector[recoveryPage.cursor];
      if (!isDeepStrictEqual(selector, recoveryPage.selector)) fail('PARAMETERS_OUTSIDE_SCOPE');
    }
    if (!Number.isFinite(deadlineMs)) fail('DEADLINE');
    if (useListImportsProof && (Object.keys(parameters).length !== 1 || !knownExports.has(parameters.ExportName))) {
      fail('PARAMETERS_OUTSIDE_SCOPE');
    }
    remaining(deadlineMs);
    verifyConfig(configPath);
    if (requireFreshBuild) verifyFirstOpenSharedTrialFreshCliBuild();
    const useOriginalModel = preserveOriginalTemplate && service === 'cloudformation' && action === 'get-template';
    if (useSignInModel) {
      if (Object.keys(parameters).length !== 2 || parameters.principalArn !== principalArn ||
        typeof parameters.sessionArn !== 'string' || !signInSessionArn.test(parameters.sessionArn)) fail('PARAMETERS_OUTSIDE_SCOPE');
      verifySignInModel();
    }
    if (useOriginalModel) {
      const fields = Object.keys(parameters).length;
      const allowedChangeSet = originalChangeSet.test(parameters.ChangeSetName ?? '') ||
        allowRetentionDispositionReads === true && parameters.StackName === retentionStack &&
        typeof parameters.ChangeSetName === 'string' && retentionChangeSet.test(parameters.ChangeSetName);
      if (typeof parameters.StackName !== 'string' || parameters.TemplateStage !== 'Original' ||
        (fields !== 2 && !(fields === 3 && allowedChangeSet))) fail('PARAMETERS_OUTSIDE_SCOPE');
      verifyOriginalModel();
    }
    let directory;
    let requestPath;
    if (!continuation) {
      try {
        directory = mkdtempSync(path.join(requestDirectory, '.t42-profile-request-'));
        requestPath = path.join(directory, 'request.json');
      } catch {
        fail('REQUEST_FILE');
      }
    }
    try {
      if (requestPath) {
        try {
          writeFileSync(requestPath, JSON.stringify(parameters), { flag: 'wx', mode: 0o600 });
        } catch {
          fail('REQUEST_FILE');
        }
      }
      // Pass an approved provider cursor only in the direct child invocation, never in a local request file.
      const input = continuation ? JSON.stringify(parameters) : 'file://' + requestPath.replaceAll('\\', '/');
      const args = [
        useOriginalModel ? 't42-stack-original' : service, action, '--profile', profile, '--region', region,
        '--cli-input-json', input,
        '--output', 'json', '--no-paginate', '--no-cli-pager', '--no-cli-auto-prompt',
        '--cli-connect-timeout', '5', '--cli-read-timeout', '15',
      ];
      if (useOriginalModel) args.push('--endpoint-url', originalEndpoint);
      if (useSignInModel) args.push('--endpoint-url', signInEndpoint);
      const modelDirectory = useOriginalModel ? originalModelDirectory : useSignInModel ? fileURLToPath(signInModels) : undefined;
      const timeout = Math.min(20_000, remaining(deadlineMs));
      if (recoveryPage) recoveryCursors.delete(operation);
      let result;
      try {
        result = spawn(awsPath, args, {
          env: modelDirectory ? { ...env, AWS_DATA_PATH: modelDirectory } : env,
          timeout, maxBuffer: 6 * 1024 * 1024, encoding: 'utf8', windowsHide: true, shell: false,
        });
      } catch {
        fail('PROCESS_UNKNOWN');
      }
      remaining(deadlineMs);
      verifyConfig(configPath);
      if (requireFreshBuild) verifyFirstOpenSharedTrialFreshCliBuild();
      if (useOriginalModel) verifyOriginalModel();
      if (useSignInModel) verifySignInModel();
      if (!result || result.error || result.signal || !Number.isInteger(result.status)) fail('PROCESS_UNKNOWN');
      if (result.status !== 0) {
        const error = new Error('T42_PROFILE_CLI_PROVIDER_ERROR');
        const providerError = /^(?:aws: \[ERROR\]: )?An error occurred \(([A-Za-z0-9_.-]{1,80})\) when calling the ([A-Za-z0-9]+) operation(?: \(reached max retries: 0\))?:/m;
        const match = providerError.exec(String(result.stderr ?? ''));
        if (match?.[2].toLowerCase() === action.replaceAll('-', '')) error.awsErrorCode = match[1];
        if (useListImportsProof) {
          const evidence = projectFirstOpenSharedTrialListImportsResult({ exportName: parameters.ExportName, result });
          if (evidence.state === 'NO_IMPORTERS') return { Imports: [], listImportsProviderEvidence: evidence };
          error.awsListImportsEvidence = evidence;
        }
        throw error;
      }
      let output;
      try {
        output = JSON.parse(String(result.stdout ?? '').trim() || '{}');
      } catch {
        fail('RESPONSE_INVALID');
      }
      if (!output || Array.isArray(output) || typeof output !== 'object') fail('RESPONSE_INVALID');
      if (action === 'get-caller-identity') return assertFirstOpenSharedTrialProfileIdentity(output);
      if (firstPage || continuation) {
        const cursor = output[recoveryPage.cursor];
        const maxPages = allowFinalRetentionAssociationPages === true && recoveryPage.cursor === 'NextToken' ? 8 : 2;
        const page = (previousPage?.page ?? 0) + 1;
        if (validCursor(cursor)) {
          const seen = previousPage?.seen ?? new Set();
          const cursorDigest = sha256(cursor);
          if (maxPages === 8 && seen.has(cursorDigest)) fail('RETENTION_ASSOCIATION_CURSOR_REPEAT');
          if (page < maxPages) {
            seen.add(cursorDigest);
            recoveryCursors.set(operation, { cursor, page, seen });
          }
        }
      }
      return output;
    } finally {
      if (requestPath) removeRequest(directory, requestPath);
    }
  };
}
