#!/usr/bin/env bash
set -euo pipefail

ACCOUNT_ID="111766607077"
REGION="ap-south-1"
ROLE_ARN="arn:aws:iam::${ACCOUNT_ID}:role/cv-generator-prod-deploy"

STATE_BUCKET_ARN="arn:aws:s3:::cv-generator-terraform-state-moh8l579"
APP_BUCKET_ARN="arn:aws:s3:::avantifellows-cv-generator-storage"
LOCK_TABLE_ARN="arn:aws:dynamodb:${REGION}:${ACCOUNT_ID}:table/cv-generator-terraform-locks"
INSTANCE_ARN="arn:aws:ec2:${REGION}:${ACCOUNT_ID}:instance/i-0ef330f674dd9aa55"
OTHER_INSTANCE_ARN="arn:aws:ec2:${REGION}:${ACCOUNT_ID}:instance/i-00000000000000000"
SG_ARN="arn:aws:ec2:${REGION}:${ACCOUNT_ID}:security-group/sg-06a0c01ec3342fa0f"
SUBNET_ARN="arn:aws:ec2:${REGION}:${ACCOUNT_ID}:subnet/subnet-434c080f"
VPC_ARN="arn:aws:ec2:${REGION}:${ACCOUNT_ID}:vpc/vpc-0123456789abcdef0"
ENI_ARN="arn:aws:ec2:${REGION}:${ACCOUNT_ID}:network-interface/eni-0123456789abcdef0"
KEYPAIR_ARN="arn:aws:ec2:${REGION}:${ACCOUNT_ID}:key-pair/AvantiFellows"
AMI_ARN="arn:aws:ec2:${REGION}::image/ami-0123456789abcdef0"
EIP_ARN="arn:aws:ec2:${REGION}:${ACCOUNT_ID}:elastic-ip/eipalloc-0dd0e016f519dbc0e"
OTHER_EIP_ARN="arn:aws:ec2:${REGION}:${ACCOUNT_ID}:elastic-ip/eipalloc-00000000000000000"
EC2_ROLE_ARN="arn:aws:iam::${ACCOUNT_ID}:role/cv-generator-ec2-role"
OTHER_ROLE_ARN="arn:aws:iam::${ACCOUNT_ID}:role/other-project-role"
PROFILE_ARN="arn:aws:iam::${ACCOUNT_ID}:instance-profile/cv-generator-ec2-profile"
APP_S3_POLICY_ARN="arn:aws:iam::${ACCOUNT_ID}:policy/cv-generator-app-s3"
SSM_POLICY_ARN="arn:aws:iam::${ACCOUNT_ID}:policy/cv-generator-ec2-ssm-agent"
ADMIN_POLICY_ARN="arn:aws:iam::aws:policy/AdministratorAccess"
KMS_KEY_ARN="arn:aws:kms:${REGION}:${ACCOUNT_ID}:key/12345678-1234-1234-1234-123456789012"
SSM_DOC_ARN="arn:aws:ssm:${REGION}::document/AWS-RunShellScript"
OTHER_SSM_DOC_ARN="arn:aws:ssm:${REGION}::document/AWS-RunPowerShellScript"

command -v aws >/dev/null 2>&1 || { echo "aws CLI is required" >&2; exit 2; }
command -v jq >/dev/null 2>&1 || { echo "jq is required" >&2; exit 2; }

failures=0

ctx() {
  printf 'ContextKeyName=%s,ContextKeyValues=%s,ContextKeyType=string' "$1" "$2"
}

check() {
  local expected="$1"
  local action="$2"
  local resource="$3"
  shift 3

  local -a cmd=(
    aws iam simulate-principal-policy
    --policy-source-arn "$ROLE_ARN"
    --action-names "$action"
    --output json
  )

  if [[ "$resource" != "*" ]]; then
    cmd+=(--resource-arns "$resource")
  fi

  if (( $# > 0 )); then
    cmd+=(--context-entries "$@")
  fi

  local output decision actual
  output="$("${cmd[@]}")"
  decision="$(jq -r '.EvaluationResults[0].EvalDecision // "unknown"' <<< "$output")"

  if [[ "$decision" == "allowed" ]]; then
    actual="ALLOW"
  else
    actual="DENY"
  fi

  printf '%s %s %s\n' "$actual" "$action" "$resource"
  if [[ "$actual" != "$expected" ]]; then
    printf 'MISMATCH: expected %s but got %s (%s) for %s on %s\n' \
      "$expected" "$actual" "$decision" "$action" "$resource" >&2
    failures=$((failures + 1))
  fi
}

# --- Expected ALLOW: S3 buckets and state objects ---
check ALLOW s3:ListBucket "$STATE_BUCKET_ARN"
check ALLOW s3:ListBucketVersions "$STATE_BUCKET_ARN"
check ALLOW s3:GetBucketVersioning "$STATE_BUCKET_ARN"
check ALLOW s3:GetBucketPublicAccessBlock "$STATE_BUCKET_ARN"
check ALLOW s3:GetEncryptionConfiguration "$STATE_BUCKET_ARN"
check ALLOW s3:GetLifecycleConfiguration "$STATE_BUCKET_ARN"
check ALLOW s3:GetReplicationConfiguration "$STATE_BUCKET_ARN"
check ALLOW s3:GetAccelerateConfiguration "$STATE_BUCKET_ARN"
check ALLOW s3:PutBucketVersioning "$STATE_BUCKET_ARN"
check ALLOW s3:PutEncryptionConfiguration "$STATE_BUCKET_ARN"
check ALLOW s3:ListBucket "$APP_BUCKET_ARN"
check ALLOW s3:ListBucketVersions "$APP_BUCKET_ARN"
check ALLOW s3:GetBucketVersioning "$APP_BUCKET_ARN"
check ALLOW s3:GetBucketPublicAccessBlock "$APP_BUCKET_ARN"
check ALLOW s3:GetEncryptionConfiguration "$APP_BUCKET_ARN"
check ALLOW s3:PutBucketPublicAccessBlock "$APP_BUCKET_ARN"
check ALLOW s3:PutEncryptionConfiguration "$APP_BUCKET_ARN"
check ALLOW s3:GetObject "${STATE_BUCKET_ARN}/terraform.tfstate"
check ALLOW s3:PutObject "${STATE_BUCKET_ARN}/terraform.tfstate"
check ALLOW s3:DeleteObject "${STATE_BUCKET_ARN}/terraform.tfstate"

# --- Expected ALLOW: DynamoDB lock table ---
check ALLOW dynamodb:GetItem "$LOCK_TABLE_ARN"
check ALLOW dynamodb:PutItem "$LOCK_TABLE_ARN"
check ALLOW dynamodb:DeleteItem "$LOCK_TABLE_ARN"
check ALLOW dynamodb:DescribeTable "$LOCK_TABLE_ARN"
check ALLOW dynamodb:DescribeContinuousBackups "$LOCK_TABLE_ARN"
check ALLOW dynamodb:DescribeTimeToLive "$LOCK_TABLE_ARN"
check ALLOW dynamodb:ListTagsOfResource "$LOCK_TABLE_ARN"
check ALLOW dynamodb:TagResource "$LOCK_TABLE_ARN"
check ALLOW dynamodb:UntagResource "$LOCK_TABLE_ARN"
check ALLOW dynamodb:UpdateTable "$LOCK_TABLE_ARN"

# --- Expected ALLOW: EC2 describe ---
check ALLOW ec2:DescribeInstances "*"
check ALLOW ec2:DescribeInstanceStatus "*"
check ALLOW ec2:DescribeInstanceAttribute "*"
check ALLOW ec2:DescribeImages "*"
check ALLOW ec2:DescribeKeyPairs "*"
check ALLOW ec2:DescribeSecurityGroups "*"
check ALLOW ec2:DescribeAddresses "*"
check ALLOW ec2:DescribeVolumes "*"

# --- Expected ALLOW: EC2 instance lifecycle ---
check ALLOW ec2:RebootInstances "$INSTANCE_ARN" "$(ctx aws:ResourceTag/Name cv-generator-instance)"
check ALLOW ec2:StopInstances "$INSTANCE_ARN" "$(ctx aws:ResourceTag/Name cv-generator-instance)"
check ALLOW ec2:StartInstances "$INSTANCE_ARN" "$(ctx aws:ResourceTag/Name cv-generator-instance)"
check ALLOW ec2:TerminateInstances "$INSTANCE_ARN" "$(ctx aws:ResourceTag/Name cv-generator-instance)"
check ALLOW ec2:ModifyInstanceAttribute "$INSTANCE_ARN" "$(ctx aws:ResourceTag/Name cv-generator-instance)"
check ALLOW ec2:GetConsoleOutput "$INSTANCE_ARN" "$(ctx aws:ResourceTag/Name cv-generator-instance)"

# --- Expected ALLOW: EC2 instance replacement (RunInstances + CreateTags) ---
check ALLOW ec2:RunInstances "arn:aws:ec2:${REGION}:${ACCOUNT_ID}:instance/*" "$(ctx aws:RequestTag/Name cv-generator-instance)"
check ALLOW ec2:RunInstances "arn:aws:ec2:${REGION}:${ACCOUNT_ID}:volume/*"
check ALLOW ec2:RunInstances "arn:aws:ec2:${REGION}:${ACCOUNT_ID}:network-interface/*"
check ALLOW ec2:RunInstances "$SUBNET_ARN"
check ALLOW ec2:RunInstances "$SG_ARN" "$(ctx aws:ResourceTag/Name cv-generator-security-group)"
check ALLOW ec2:RunInstances "$KEYPAIR_ARN"
check ALLOW ec2:RunInstances "$AMI_ARN"
check ALLOW ec2:CreateTags "arn:aws:ec2:${REGION}:${ACCOUNT_ID}:instance/*" "$(ctx ec2:CreateAction RunInstances)"
check ALLOW ec2:CreateTags "arn:aws:ec2:${REGION}:${ACCOUNT_ID}:security-group/*" "$(ctx ec2:CreateAction CreateSecurityGroup)"
check ALLOW ec2:CreateTags "arn:aws:ec2:${REGION}:${ACCOUNT_ID}:elastic-ip/*" "$(ctx ec2:CreateAction AllocateAddress)"
check ALLOW ec2:CreateTags "$INSTANCE_ARN" "$(ctx aws:ResourceTag/Name cv-generator-instance)"
check ALLOW ec2:DeleteTags "$INSTANCE_ARN" "$(ctx aws:ResourceTag/Name cv-generator-instance)"

# --- Expected ALLOW: EC2 security group ---
check ALLOW ec2:CreateSecurityGroup "arn:aws:ec2:${REGION}:${ACCOUNT_ID}:security-group/*" "$(ctx aws:RequestTag/Name cv-generator-security-group)"
check ALLOW ec2:CreateSecurityGroup "$VPC_ARN"
check ALLOW ec2:AuthorizeSecurityGroupIngress "$SG_ARN" "$(ctx aws:ResourceTag/Name cv-generator-security-group)"
check ALLOW ec2:AuthorizeSecurityGroupEgress "$SG_ARN" "$(ctx aws:ResourceTag/Name cv-generator-security-group)"
check ALLOW ec2:RevokeSecurityGroupIngress "$SG_ARN" "$(ctx aws:ResourceTag/Name cv-generator-security-group)"
check ALLOW ec2:RevokeSecurityGroupEgress "$SG_ARN" "$(ctx aws:ResourceTag/Name cv-generator-security-group)"
check ALLOW ec2:DeleteSecurityGroup "$SG_ARN" "$(ctx aws:ResourceTag/Name cv-generator-security-group)"

# --- Expected ALLOW: EC2 Elastic IP ---
check ALLOW ec2:AssociateAddress "$EIP_ARN"
check ALLOW ec2:AssociateAddress "$INSTANCE_ARN" "$(ctx aws:ResourceTag/Name cv-generator-instance)"
check ALLOW ec2:DisassociateAddress "$EIP_ARN"
check ALLOW ec2:DisassociateAddress "$INSTANCE_ARN" "$(ctx aws:ResourceTag/Name cv-generator-instance)"
check ALLOW ec2:DisassociateAddress "$ENI_ARN"
check ALLOW ec2:AllocateAddress "arn:aws:ec2:${REGION}:${ACCOUNT_ID}:elastic-ip/*" "$(ctx aws:RequestTag/Name cv-generator-eip)"
check ALLOW ec2:ReleaseAddress "$EIP_ARN"

# --- Expected ALLOW: IAM ---
check ALLOW iam:GetRole "$EC2_ROLE_ARN"
check ALLOW iam:ListAttachedRolePolicies "$EC2_ROLE_ARN"
check ALLOW iam:CreateRole "$EC2_ROLE_ARN"
check ALLOW iam:UpdateAssumeRolePolicy "$EC2_ROLE_ARN"
check ALLOW iam:PutRolePolicy "$EC2_ROLE_ARN"
check ALLOW iam:DeleteRolePolicy "$EC2_ROLE_ARN"
check ALLOW iam:TagRole "$EC2_ROLE_ARN"
check ALLOW iam:AttachRolePolicy "$EC2_ROLE_ARN" "$(ctx iam:PolicyARN "$APP_S3_POLICY_ARN")"
check ALLOW iam:DetachRolePolicy "$EC2_ROLE_ARN" "$(ctx iam:PolicyARN "$SSM_POLICY_ARN")"
check ALLOW iam:GetPolicy "$APP_S3_POLICY_ARN"
check ALLOW iam:GetPolicyVersion "$APP_S3_POLICY_ARN"
check ALLOW iam:ListPolicyVersions "$APP_S3_POLICY_ARN"
check ALLOW iam:CreatePolicyVersion "$APP_S3_POLICY_ARN"
check ALLOW iam:DeletePolicyVersion "$APP_S3_POLICY_ARN"
check ALLOW iam:GetInstanceProfile "$PROFILE_ARN"
check ALLOW iam:CreateInstanceProfile "$PROFILE_ARN"
check ALLOW iam:AddRoleToInstanceProfile "$PROFILE_ARN"
check ALLOW iam:RemoveRoleFromInstanceProfile "$PROFILE_ARN"
check ALLOW iam:PassRole "$EC2_ROLE_ARN" "$(ctx iam:PassedToService ec2.amazonaws.com)"

# --- Expected ALLOW: KMS via EC2 for EBS ---
check ALLOW kms:CreateGrant "$KMS_KEY_ARN" "$(ctx kms:ViaService "ec2.${REGION}.amazonaws.com")"
check ALLOW kms:Decrypt "$KMS_KEY_ARN" "$(ctx kms:ViaService "ec2.${REGION}.amazonaws.com")"
check ALLOW kms:DescribeKey "$KMS_KEY_ARN" "$(ctx kms:ViaService "ec2.${REGION}.amazonaws.com")"
check ALLOW kms:GenerateDataKeyWithoutPlaintext "$KMS_KEY_ARN" "$(ctx kms:ViaService "ec2.${REGION}.amazonaws.com")"
check ALLOW kms:ReEncryptFrom "$KMS_KEY_ARN" "$(ctx kms:ViaService "ec2.${REGION}.amazonaws.com")"
check ALLOW kms:ReEncryptTo "$KMS_KEY_ARN" "$(ctx kms:ViaService "ec2.${REGION}.amazonaws.com")"

# --- Expected ALLOW: SSM ---
check ALLOW ssm:SendCommand "$SSM_DOC_ARN"
check ALLOW ssm:SendCommand "$INSTANCE_ARN" "$(ctx ssm:resourceTag/Name cv-generator-instance)"
check ALLOW ssm:DescribeInstanceInformation "*"
check ALLOW ssm:GetCommandInvocation "*"
check ALLOW ssm:ListCommandInvocations "*"
check ALLOW ssm:CancelCommand "*"

# --- Expected DENY: least-privilege guardrails ---
check DENY s3:GetObject "${APP_BUCKET_ARN}/resumes/sample.pdf"
check DENY s3:PutObject "${APP_BUCKET_ARN}/resumes/sample.pdf"
check DENY s3:DeleteObject "${APP_BUCKET_ARN}/resumes/sample.pdf"
check DENY s3:DeleteBucket "$APP_BUCKET_ARN"
check DENY s3:DeleteBucket "$STATE_BUCKET_ARN"
check DENY dynamodb:DeleteTable "$LOCK_TABLE_ARN"
check DENY iam:AttachRolePolicy "$EC2_ROLE_ARN" "$(ctx iam:PolicyARN "$ADMIN_POLICY_ARN")"
check DENY iam:PutRolePolicy "$ROLE_ARN"
check DENY iam:AttachRolePolicy "$ROLE_ARN" "$(ctx iam:PolicyARN "$APP_S3_POLICY_ARN")"
check DENY iam:GetRole "$ROLE_ARN"
check DENY iam:PassRole "$EC2_ROLE_ARN" "$(ctx iam:PassedToService lambda.amazonaws.com)"
check DENY iam:PassRole "$OTHER_ROLE_ARN" "$(ctx iam:PassedToService ec2.amazonaws.com)"
check DENY ec2:TerminateInstances "$OTHER_INSTANCE_ARN"
check DENY ec2:RunInstances "arn:aws:ec2:${REGION}:${ACCOUNT_ID}:instance/*"
check DENY ec2:CreateTags "$OTHER_INSTANCE_ARN"
check DENY ec2:AssociateAddress "$OTHER_EIP_ARN"
check DENY ec2:DisassociateAddress "$OTHER_EIP_ARN"
check DENY kms:Decrypt "$KMS_KEY_ARN"
check DENY ssm:SendCommand "$OTHER_INSTANCE_ARN"
check DENY ssm:SendCommand "$OTHER_SSM_DOC_ARN"

if (( failures > 0 )); then
  printf '%d simulation check(s) failed.\n' "$failures" >&2
  exit 1
fi
