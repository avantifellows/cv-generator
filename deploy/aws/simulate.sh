#!/usr/bin/env bash
# Simulate effective permissions for cv-generator-prod-deploy (or a local policy
# file via --policy-file <path> before the role exists).
#
# Caveat: aws iam simulate-principal-policy (and simulate-custom-policy) does
# not read real resource tags or resource-based policies; tag-based ALLOW checks
# pass here because this script supplies the expected tag in --context-entries.
set -euo pipefail

POLICY_FILE=""

usage() {
  cat <<'EOF'
Usage: deploy/aws/simulate.sh [--policy-file <path>]

Without flags, runs `aws iam simulate-principal-policy` against
arn:aws:iam::111766607077:role/cv-generator-prod-deploy.

With --policy-file <path>, runs `aws iam simulate-custom-policy` against the
given local policy JSON file (useful before the role is created).
EOF
}

while (( $# > 0 )); do
  case "$1" in
    --policy-file)
      if (( $# < 2 )) || [[ -z "$2" ]]; then
        echo "--policy-file requires a path argument" >&2
        usage >&2
        exit 2
      fi
      POLICY_FILE="$2"
      shift 2
      ;;
    --policy-file=*)
      POLICY_FILE="${1#*=}"
      if [[ -z "$POLICY_FILE" ]]; then
        echo "--policy-file requires a path argument" >&2
        usage >&2
        exit 2
      fi
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

POLICY_JSON=""
if [[ -n "$POLICY_FILE" && ! -f "$POLICY_FILE" ]]; then
  echo "Policy file not found: $POLICY_FILE" >&2
  exit 2
fi
if [[ -n "$POLICY_FILE" ]]; then
  # Pass the policy minified: the CLI mangles a pretty-printed file:// value for this list parameter.
  POLICY_JSON="$(jq -c . "$POLICY_FILE")"
fi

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
EC2_WILDCARD_ARN="arn:aws:ec2:${REGION}:${ACCOUNT_ID}:*/*"
EC2_ROLE_ARN="arn:aws:iam::${ACCOUNT_ID}:role/cv-generator-ec2-role"
BACKDOOR_ROLE_ARN="arn:aws:iam::${ACCOUNT_ID}:role/cv-generator-backdoor"
OTHER_ROLE_ARN="arn:aws:iam::${ACCOUNT_ID}:role/other-project-role"
PROFILE_ARN="arn:aws:iam::${ACCOUNT_ID}:instance-profile/cv-generator-ec2-profile"
APP_S3_POLICY_ARN="arn:aws:iam::${ACCOUNT_ID}:policy/cv-generator-app-s3"
SSM_POLICY_ARN="arn:aws:iam::${ACCOUNT_ID}:policy/cv-generator-ec2-ssm-agent"
ADMIN_CUSTOM_POLICY_ARN="arn:aws:iam::${ACCOUNT_ID}:policy/cv-generator-admin"
ADMIN_POLICY_ARN="arn:aws:iam::aws:policy/AdministratorAccess"
KMS_KEY_ARN="arn:aws:kms:${REGION}:${ACCOUNT_ID}:key/12345678-1234-1234-1234-123456789012"
SSM_DOC_ARN="arn:aws:ssm:${REGION}::document/AWS-RunShellScript"
OTHER_SSM_DOC_ARN="arn:aws:ssm:${REGION}::document/AWS-RunPowerShellScript"

command -v aws >/dev/null 2>&1 || { echo "aws CLI is required" >&2; exit 2; }
command -v jq >/dev/null 2>&1 || { echo "jq is required" >&2; exit 2; }

allow_ok=0
deny_ok=0
mismatches=0
errors=0

ctx() {
  printf 'ContextKeyName=%s,ContextKeyValues=%s,ContextKeyType=string' "$1" "$2"
}

check() {
  local expected="$1"
  local action="$2"
  local resource="$3"
  shift 3

  local -a cmd
  if [[ -n "$POLICY_FILE" ]]; then
    cmd=(
      aws iam simulate-custom-policy
      --policy-input-list "$POLICY_JSON"
      --action-names "$action"
      --output json
    )
  else
    cmd=(
      aws iam simulate-principal-policy
      --policy-source-arn "$ROLE_ARN"
      --action-names "$action"
      --output json
    )
  fi

  if [[ "$resource" != "*" ]]; then
    cmd+=(--resource-arns "$resource")
  fi

  if (( $# > 0 )); then
    cmd+=(--context-entries "$@")
  fi

  local output decision actual
  if ! output="$("${cmd[@]}" 2>&1)"; then
    printf 'ERROR %s %s\n' "$action" "$resource"
    printf 'ERROR: %s on %s: %s\n' "$action" "$resource" "$output" >&2
    errors=$((errors + 1))
    return 0
  fi

  if ! decision="$(jq -er '.EvaluationResults[0].EvalDecision' <<< "$output" 2>/dev/null)"; then
    printf 'ERROR %s %s\n' "$action" "$resource"
    printf 'ERROR: failed to parse simulator output for %s on %s\n' "$action" "$resource" >&2
    errors=$((errors + 1))
    return 0
  fi

  if [[ "$decision" == "allowed" ]]; then
    actual="ALLOW"
  else
    actual="DENY"
  fi

  printf '%s %s %s\n' "$actual" "$action" "$resource"
  if [[ "$actual" != "$expected" ]]; then
    printf 'MISMATCH: expected %s but got %s (%s) for %s on %s\n' \
      "$expected" "$actual" "$decision" "$action" "$resource" >&2
    mismatches=$((mismatches + 1))
  elif [[ "$expected" == "ALLOW" ]]; then
    allow_ok=$((allow_ok + 1))
  else
    deny_ok=$((deny_ok + 1))
  fi
}

# --- Expected ALLOW: S3 buckets (Terraform refresh + config writes) and state objects ---
for bucket in "$STATE_BUCKET_ARN" "$APP_BUCKET_ARN"; do
  check ALLOW s3:ListBucket "$bucket"
  check ALLOW s3:GetBucketCORS "$bucket"
  check ALLOW s3:GetBucketWebsite "$bucket"
  check ALLOW s3:GetBucketAcl "$bucket"
  check ALLOW s3:GetBucketPolicy "$bucket"
  check ALLOW s3:GetBucketLogging "$bucket"
  check ALLOW s3:GetBucketRequestPayment "$bucket"
  check ALLOW s3:GetBucketObjectLockConfiguration "$bucket"
  check ALLOW s3:GetBucketOwnershipControls "$bucket"
  check ALLOW s3:GetBucketTagging "$bucket"
  check ALLOW s3:GetBucketLocation "$bucket"
  check ALLOW s3:GetBucketVersioning "$bucket"
  check ALLOW s3:GetBucketPublicAccessBlock "$bucket"
  check ALLOW s3:GetEncryptionConfiguration "$bucket"
  check ALLOW s3:GetLifecycleConfiguration "$bucket"
  check ALLOW s3:GetReplicationConfiguration "$bucket"
  check ALLOW s3:GetAccelerateConfiguration "$bucket"
  check ALLOW s3:PutBucketVersioning "$bucket"
  check ALLOW s3:PutBucketPublicAccessBlock "$bucket"
  check ALLOW s3:PutBucketTagging "$bucket"
  check ALLOW s3:PutEncryptionConfiguration "$bucket"
done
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
check ALLOW ec2:DescribeInstanceCreditSpecifications "*"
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
check ALLOW ec2:ModifyInstanceAttribute "$SG_ARN" "$(ctx aws:ResourceTag/Name cv-generator-security-group)"
check ALLOW ec2:DeleteSecurityGroup "$SG_ARN" "$(ctx aws:ResourceTag/Name cv-generator-security-group)"

# --- Expected ALLOW: EC2 Elastic IP ---
check ALLOW ec2:AssociateAddress "$EIP_ARN"
check ALLOW ec2:AssociateAddress "$INSTANCE_ARN" "$(ctx aws:ResourceTag/Name cv-generator-instance)"
check ALLOW ec2:AssociateAddress "$ENI_ARN"
check ALLOW ec2:DisassociateAddress "$EIP_ARN"
check ALLOW ec2:DisassociateAddress "$ENI_ARN"
check ALLOW ec2:DisassociateAddress "$EC2_WILDCARD_ARN"
# Allowed by EC2ElasticIPDisassociateAfterReplace (arn:aws:ec2:ap-south-1:111766607077:*/*),
# which AWS requires when Terraform's aws_eip disassociates an old association during instance replacement.
check ALLOW ec2:DisassociateAddress "$OTHER_EIP_ARN"
check ALLOW ec2:AllocateAddress "arn:aws:ec2:${REGION}:${ACCOUNT_ID}:elastic-ip/*" "$(ctx aws:RequestTag/Name cv-generator-eip)"
check ALLOW ec2:ReleaseAddress "$EIP_ARN"

# --- Expected ALLOW: IAM ---
check ALLOW iam:GetRole "$EC2_ROLE_ARN"
check ALLOW iam:ListRolePolicies "$EC2_ROLE_ARN"
check ALLOW iam:ListAttachedRolePolicies "$EC2_ROLE_ARN"
check ALLOW iam:CreateRole "$EC2_ROLE_ARN"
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
check ALLOW iam:GetPolicy "$SSM_POLICY_ARN"
check ALLOW iam:GetPolicyVersion "$SSM_POLICY_ARN"
check ALLOW iam:ListPolicyVersions "$SSM_POLICY_ARN"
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
check DENY s3:PutBucketPolicy "$APP_BUCKET_ARN"
check DENY s3:PutBucketAcl "$APP_BUCKET_ARN"
check DENY s3:DeleteBucket "$APP_BUCKET_ARN"
check DENY s3:DeleteBucket "$STATE_BUCKET_ARN"
check DENY dynamodb:DeleteTable "$LOCK_TABLE_ARN"
check DENY iam:CreateRole "$BACKDOOR_ROLE_ARN"
check DENY iam:PutRolePolicy "$BACKDOOR_ROLE_ARN"
check DENY iam:CreatePolicy "$ADMIN_CUSTOM_POLICY_ARN"
check DENY iam:UpdateAssumeRolePolicy "$EC2_ROLE_ARN"
check DENY iam:AttachRolePolicy "$EC2_ROLE_ARN" "$(ctx iam:PolicyARN "$ADMIN_POLICY_ARN")"
check DENY iam:PutRolePolicy "$ROLE_ARN"
check DENY iam:AttachRolePolicy "$ROLE_ARN" "$(ctx iam:PolicyARN "$APP_S3_POLICY_ARN")"
check DENY iam:GetRole "$ROLE_ARN"
check DENY iam:PassRole "$EC2_ROLE_ARN" "$(ctx iam:PassedToService lambda.amazonaws.com)"
check DENY iam:PassRole "$OTHER_ROLE_ARN" "$(ctx iam:PassedToService ec2.amazonaws.com)"
check DENY ec2:TerminateInstances "$OTHER_INSTANCE_ARN" "$(ctx aws:ResourceTag/Name other)"
check DENY ec2:RunInstances "arn:aws:ec2:${REGION}:${ACCOUNT_ID}:instance/*" "$(ctx aws:RequestTag/Name other)"
check DENY ec2:CreateTags "$OTHER_INSTANCE_ARN" "$(ctx aws:ResourceTag/Name other)"
check DENY ec2:AssociateAddress "$OTHER_EIP_ARN"
check DENY kms:Decrypt "$KMS_KEY_ARN"
check DENY ssm:SendCommand "$OTHER_INSTANCE_ARN" "$(ctx ssm:resourceTag/Name other)"
check DENY ssm:SendCommand "$OTHER_SSM_DOC_ARN"

printf '%d allow ok, %d deny ok, %d mismatches, %d errors\n' \
  "$allow_ok" "$deny_ok" "$mismatches" "$errors"

if (( mismatches > 0 || errors > 0 )); then
  exit 1
fi
