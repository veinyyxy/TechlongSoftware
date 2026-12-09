const schema = 'techlong/branch-ecr-target/v1';
const ownerId = '14145707';
const issuer = 'token.actions.githubusercontent.com';
const rolePath = /^(?:[A-Za-z0-9_+=,.@-]+\/)*[A-Za-z0-9_+=,.@-]{1,64}$/;
const sources = {
  platform: { repository: 'veinyyxy/TechlongSoftware', id: '1323312747', subject: 'repo:veinyyxy@14145707/TechlongSoftware@1323312747' },
  tenant: { repository: 'veinyyxy/SpeedFeast_Backend_main', id: '1064124445', subject: 'repo:veinyyxy/SpeedFeast_Backend_main' },
};
const actions = ['ecr:BatchCheckLayerAvailability', 'ecr:InitiateLayerUpload', 'ecr:UploadLayerPart',
  'ecr:CompleteLayerUpload', 'ecr:PutImage', 'ecr:BatchGetImage'];
const isRecord = value => value && typeof value === 'object' && !Array.isArray(value);
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);
const requireTarget = (ok, code) => { if (!ok) throw Error('ECR_RELEASE_' + code); };

export function ecrBranchSource(kind) {
  requireTarget(Object.hasOwn(sources, kind), 'SOURCE');
  return { ...sources[kind], ownerId };
}

export function branchEcrTarget({ account, region, repository, publication }) {
  requireTarget(matches(/^\d{12}$/, account), 'ACCOUNT');
  requireTarget(matches(/^[a-z]{2}(?:-[a-z]+)+-\d+$/, region) && !/^(cn|us-gov|us-iso)/.test(region), 'REGION');
  requireTarget(matches(/^(?=.{2,256}$)[a-z0-9]+(?:[._/-][a-z0-9]+)*$/, repository), 'ECR_REPOSITORY');
  requireTarget(isRecord(publication) && Object.keys(publication).sort().join(',') === 'environment,roleArn', 'PUBLICATION');
  const { environment, roleArn } = publication;
  requireTarget(matches(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, environment), 'ENVIRONMENT');
  const prefix = `arn:aws:iam::${account}:role/`;
  requireTarget(typeof roleArn === 'string' && roleArn.length <= prefix.length + 576 && roleArn.startsWith(prefix) &&
    rolePath.test(roleArn.slice(prefix.length)), 'ROLE_ARN');
  const repositoryArn = `arn:aws:ecr:${region}:${account}:repository/${repository}`;
  return { schema, account, region, repository, repositoryArn, environment, roleArn };
}

export function configuredBranchEcrTarget(env) {
  let raw;
  try {
    requireTarget(typeof env.ECR_RELEASE_TARGET === 'string' && env.ECR_RELEASE_TARGET.length <= 4096, 'TARGET');
    raw = JSON.parse(env.ECR_RELEASE_TARGET);
  } catch { requireTarget(false, 'TARGET'); }
  requireTarget(isRecord(raw) && raw.schema === schema &&
    Object.keys(raw).sort().join(',') === 'account,environment,region,repository,repositoryArn,roleArn,schema', 'TARGET');
  const target = branchEcrTarget({ ...raw, publication: { environment: raw.environment, roleArn: raw.roleArn } });
  requireTarget(raw.repositoryArn === target.repositoryArn, 'REPOSITORY_ARN');
  requireTarget(env.ECR_RELEASE_ENVIRONMENT === target.environment, 'ENVIRONMENT');
  requireTarget(env.ECR_RELEASE_ROLE_ARN === target.roleArn, 'ROLE_ARN');
  return target;
}

export function branchEcrPolicy({ region, repositoryArn }) {
  const Condition = { StringEquals: { 'aws:RequestedRegion': region } };
  return { Version: '2012-10-17', Statement: [
    { Effect: 'Allow', Action: 'ecr:GetAuthorizationToken', Resource: '*', Condition },
    { Effect: 'Allow', Action: [...actions], Resource: repositoryArn, Condition },
  ] };
}

export function renderBranchEcrPublication(kind, target) {
  const source = ecrBranchSource(kind);
  const { account, environment, roleArn } = target;
  const fullPath = roleArn.slice(roleArn.indexOf(':role/') + ':role'.length);
  const nameStart = fullPath.lastIndexOf('/') + 1;
  const subject = `${source.subject}:environment:${environment}`;
  return {
    target,
    repositoryVariables: { ECR_RELEASE_ENVIRONMENT: environment },
    environmentVariables: { ECR_RELEASE_TARGET: JSON.stringify(target), ECR_RELEASE_ROLE_ARN: roleArn },
    roleTemplate: { AWSTemplateFormatVersion: '2010-09-09', Resources: { EcrReleaseRole: {
      Type: 'AWS::IAM::Role', Properties: {
        RoleName: fullPath.slice(nameStart), Path: fullPath.slice(0, nameStart),
        AssumeRolePolicyDocument: { Version: '2012-10-17', Statement: [{
          Effect: 'Allow', Action: 'sts:AssumeRoleWithWebIdentity',
          Principal: { Federated: `arn:aws:iam::${account}:oidc-provider/${issuer}` },
          Condition: { StringEquals: { [`${issuer}:aud`]: 'sts.amazonaws.com', [`${issuer}:sub`]: subject } },
        }] },
        Policies: [{ PolicyName: 'ExactEcrRepository', PolicyDocument: branchEcrPolicy(target) }],
      },
    } }, Outputs: { RoleArn: { Value: { 'Fn::GetAtt': ['EcrReleaseRole', 'Arn'] } } } },
  };
}
