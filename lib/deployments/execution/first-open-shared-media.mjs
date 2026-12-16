export const FIRST_OPEN_SHARED_TENANT_BUCKET = "techlong-sandbox-tenant-files-402010193138-ca-central-1";
export const FIRST_OPEN_SHARED_TENANT_BUCKET_OUTPUT = "FirstOpenSharedTenantFilesBucket";
export const FIRST_OPEN_SHARED_TENANT_MEDIA_URL_OUTPUT = "FirstOpenSharedTenantMediaUrl";
export const FIRST_OPEN_SHARED_TENANT_MEDIA_VIEWER = "techlong-sandbox-shared-tenant-products";

const bucket = "FirstOpenSharedTenantFiles";
const origin = "FirstOpenSharedTenantMediaOrigin";
const viewer = "FirstOpenSharedTenantMediaViewer";
const distribution = "FirstOpenSharedTenantMediaDistribution";
const bucketPolicy = "FirstOpenSharedTenantFilesPolicy";
const tenant = /^app_(?:[a-f0-9]{24}|[a-f0-9]{32})$/;

export function sharedTenantObjectPrefix(instanceId) {
  if (typeof instanceId !== "string" || !tenant.test(instanceId)) {
    throw Error("SHARED_TENANT_MEDIA_INSTANCE_ID_REQUIRED");
  }
  return "tenants/" + instanceId + "/";
}

export function sharedTenantS3Statements(instanceId, target = { account: "402010193138", mediaBucket: FIRST_OPEN_SHARED_TENANT_BUCKET }) {
  const prefix = sharedTenantObjectPrefix(instanceId);
  const arn = "arn:aws:s3:::" + target.mediaBucket;
  const owner = { "s3:ResourceAccount": target.account };
  return [
    { Effect: "Allow", Action: ["s3:ListBucket"], Resource: arn,
      Condition: { StringEquals: owner, StringLike: { "s3:prefix": [prefix + "*"] } } },
    { Effect: "Allow", Action: ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"], Resource: arn + "/" + prefix + "*",
      Condition: { StringEquals: owner } },
  ];
}

// Products are public media. Every other key is rejected at the CDN, and
// direct access to the private bucket still requires an authorized AWS role.
const publicProductsViewer = String.raw`function handler(event) {
  var request = event.request;
  if (!/^\/tenants\/app_(?:[a-f0-9]{24}|[a-f0-9]{32})\/products\/[0-9]{4}\/(?:0[1-9]|1[0-2])\/[0-9a-f-]{36}\.(?:jpg|png|webp)$/.test(request.uri)) {
    return { statusCode: 404, statusDescription: 'Not Found' };
  }
  return request;
}`;

export function renderFirstOpenSharedTenantMedia({ mediaBucket = FIRST_OPEN_SHARED_TENANT_BUCKET,
  mediaViewer = FIRST_OPEN_SHARED_TENANT_MEDIA_VIEWER, mediaOrigin = 'techlong-sandbox-shared-tenant-media' } = {}) {
  const ref = logicalId => ({ Ref: logicalId });
  const get = (logicalId, attribute) => ({ "Fn::GetAtt": [logicalId, attribute] });
  const objects = { "Fn::Sub": "${" + bucket + ".Arn}/*" };
  const resources = {
    [bucket]: {
      Type: "AWS::S3::Bucket", DeletionPolicy: "Retain", UpdateReplacePolicy: "Retain", Properties: {
        BucketName: mediaBucket,
        BucketEncryption: { ServerSideEncryptionConfiguration: [{ ServerSideEncryptionByDefault: { SSEAlgorithm: "AES256" } }] },
        OwnershipControls: { Rules: [{ ObjectOwnership: "BucketOwnerEnforced" }] },
        VersioningConfiguration: { Status: "Enabled" },
        PublicAccessBlockConfiguration: { BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: true },
      },
    },
    [origin]: {
      Type: "AWS::CloudFront::OriginAccessControl", Properties: { OriginAccessControlConfig: {
        Name: mediaOrigin,
        OriginAccessControlOriginType: "s3", SigningBehavior: "always", SigningProtocol: "sigv4",
      } },
    },
    [viewer]: {
      Type: "AWS::CloudFront::Function", Properties: {
        Name: mediaViewer, AutoPublish: true,
        FunctionConfig: { Comment: "Only tenant product images are public", Runtime: "cloudfront-js-2.0" },
        FunctionCode: publicProductsViewer,
      },
    },
    [distribution]: {
      Type: "AWS::CloudFront::Distribution", Properties: { DistributionConfig: {
        Comment: "Shared private tenant bucket with a public product image path",
        Enabled: true, PriceClass: "PriceClass_100", HttpVersion: "http2", IPV6Enabled: true,
        Origins: [{
          Id: "tenant-media", DomainName: get(bucket, "RegionalDomainName"),
          OriginAccessControlId: ref(origin), S3OriginConfig: { OriginAccessIdentity: "" },
        }],
        DefaultCacheBehavior: {
          TargetOriginId: "tenant-media", ViewerProtocolPolicy: "redirect-to-https",
          AllowedMethods: ["GET", "HEAD"], CachedMethods: ["GET", "HEAD"], Compress: true,
          CachePolicyId: "658327ea-f89d-4fab-a63d-7e88639e58f6",
          FunctionAssociations: [{ EventType: "viewer-request", FunctionARN: get(viewer, "FunctionMetadata.FunctionARN") }],
        },
      } },
    },
    [bucketPolicy]: {
      Type: "AWS::S3::BucketPolicy", Properties: {
        Bucket: ref(bucket), PolicyDocument: { Version: "2012-10-17", Statement: [
          { Effect: "Deny", Principal: "*", Action: "s3:*", Resource: [get(bucket, "Arn"), objects],
            Condition: { Bool: { "aws:SecureTransport": "false" } } },
          { Effect: "Allow", Principal: { Service: "cloudfront.amazonaws.com" }, Action: "s3:GetObject",
            Resource: { "Fn::Sub": "${" + bucket + ".Arn}/tenants/*/products/*" },
            Condition: { StringEquals: { "AWS:SourceArn": { "Fn::Sub":
              "arn:${AWS::Partition}:cloudfront::${AWS::AccountId}:distribution/${" + distribution + "}" } } } },
        ] },
      },
    },
  };
  return {
    resources,
    outputs: {
      [FIRST_OPEN_SHARED_TENANT_BUCKET_OUTPUT]: { Value: ref(bucket) },
      [FIRST_OPEN_SHARED_TENANT_MEDIA_URL_OUTPUT]: { Value: { "Fn::Sub": "https://${" + distribution + ".DomainName}" } },
    },
  };
}
