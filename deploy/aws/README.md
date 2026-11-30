# AWS Deploy Role (`cv-generator-prod-deploy`)

GitHub Actions deploys production from `new-feature-branch` (`.github/workflows/terraform.yml`) by assuming the IAM role `arn:aws:iam::111766607077:role/cv-generator-prod-deploy` over GitHub OIDC. No long-lived AWS access keys are stored in GitHub.

This role is **created and updated manually** (`ManagedBy=manual`, outside `terraform/`), matching the convention used by other Avanti Fellows projects. It uses the existing account OIDC provider `arn:aws:iam::111766607077:oidc-provider/token.actions.githubusercontent.com` and trusts only `repo:avantifellows/cv-generator:environment:Production` (never `pull_request` refs). No permissions boundary is attached; permissions live in a single inline policy named `deploy`.

## Rollout order

1. **Create the `Production` GitHub environment first**, with deployment branch rules restricted exclusively to `new-feature-branch`, **before** creating the IAM role (so no other branch can claim `environment:Production` while the role exists).
2. **Create the IAM role and attach the inline `deploy` policy** (commands below).
3. **Run `./deploy/aws/simulate.sh`** to verify expected allows and denies (you can also dry-run before step 2 with `./deploy/aws/simulate.sh --policy-file deploy/aws/cv-generator-prod-deploy-policy.json`).
4. **Merge the PR** to `new-feature-branch`.

## Create or update the role

Run from the repository root with an IAM-admin AWS profile:

```bash
# Create the role (first time only)
aws iam create-role \
  --role-name cv-generator-prod-deploy \
  --assume-role-policy-document file://deploy/aws/cv-generator-prod-deploy-trust.json \
  --description "GitHub Actions OIDC deploy role for avantifellows/cv-generator (Production)" \
  --tags \
    Key=ManagedBy,Value=manual \
    Key=Purpose,Value=root-key-replacement \
    Key=Repo,Value=cv-generator

# Attach or update the inline deploy policy
aws iam put-role-policy \
  --role-name cv-generator-prod-deploy \
  --policy-name deploy \
  --policy-document file://deploy/aws/cv-generator-prod-deploy-policy.json
```

If the trust policy changes later:

```bash
aws iam update-assume-role-policy \
  --role-name cv-generator-prod-deploy \
  --policy-document file://deploy/aws/cv-generator-prod-deploy-trust.json
```

Verify effective permissions with the IAM Policy Simulator before cutting over:

```bash
./deploy/aws/simulate.sh
```

> **Notes:**
> - OIDC role sessions last **1 hour** by default, matching the workflow job's `timeout-minutes: 60`. If `timeout-minutes` is raised, also set `role-duration-seconds` in `.github/workflows/terraform.yml` and raise the role's `--max-session-duration`.
> - Root EBS volume modifications (`ec2:ModifyVolume`) are admin-only by design.
> - Changing the EC2 role's trust policy (`iam:UpdateAssumeRolePolicy`) is admin-only by design.
> - If Elastic IP `eipalloc-0dd0e016f519dbc0e` is ever replaced with a new allocation, update its ARN in `deploy/aws/cv-generator-prod-deploy-policy.json` and re-run `put-role-policy`.

## Inline policy statements (`deploy`)

Actions are scoped by ARN and condition keys wherever AWS supports resource-level permissions. Actions marked `*` below do not support resource-level permissions in AWS IAM (or, for `ssm:CancelCommand`, are grouped with status reads on `*` as required by the workflow).

| Sid | What needs it |
| --- | --- |
| `S3BucketConfig` | Terraform backend init and Terraform refresh/apply on both `cv-generator-terraform-state-moh8l579` and `avantifellows-cv-generator-storage`. Writes are restricted to `PutBucketVersioning`, `PutBucketPublicAccessBlock`, `PutBucketTagging`, and `PutEncryptionConfiguration` (no `PutBucketPolicy`, `PutBucketAcl`, or `DeleteBucket`). |
| `S3TerraformStateObjects` | Terraform S3 backend reading, writing, and deleting state objects in `cv-generator-terraform-state-moh8l579/*` only. No object access on the app resume bucket. |
| `DynamoDBTerraformLocks` | Terraform state locking and managing `cv-generator-terraform-locks`. No `dynamodb:DeleteTable`. |
| `EC2DescribeReadOnly` | Terraform refresh/data sources (`aws_ami`, `aws_key_pair`, instance, SG, EIP) and workflow waiters (`describe-instances`, `instance-running`, `instance-status-ok`). Uses `Resource: "*"` because `ec2:Describe*` does not support resource-level permissions. |
| `EC2InstanceLifecycle` | Workflow fallback reboot (`ec2:RebootInstances`) and Terraform instance replacement/updates (`TerminateInstances`, `StopInstances`, `StartInstances`, `ModifyInstanceAttribute`, `GetConsoleOutput`) conditioned on `aws:ResourceTag/Name = cv-generator-instance`. |
| `EC2RunInstancesInstance` | Launching a replacement instance during `terraform apply -replace=aws_instance.cv_generator` or `user_data` changes; requires request tag `Name = cv-generator-instance`. |
| `EC2RunInstancesDependencies` | Companion resource types evaluated by `ec2:RunInstances` in `ap-south-1`: root EBS volume, ENI, default VPC subnet, key pair `AvantiFellows`, and Canonical Ubuntu AMI. |
| `EC2CreateTagsOnCreate` | Tagging EC2 resources at creation time via `ec2:CreateAction` (`RunInstances`, `CreateSecurityGroup`, `AllocateAddress`). |
| `EC2ManageCvGeneratorTags` | Updating or deleting tags on existing cv-generator EC2 resources already tagged with one of the cv-generator `Name` tags. |
| `EC2CreateSecurityGroup` | Creating the security group if recreated by Terraform; requires request tag `Name = cv-generator-security-group`. |
| `EC2CreateSecurityGroupVpc` | VPC resource check required alongside `EC2CreateSecurityGroup` when creating a security group in `ap-south-1`. |
| `EC2SecurityGroupManage` | Managing ingress/egress rules, modifying instance security groups (`ModifyInstanceAttribute`), deleting, or attaching the security group during `RunInstances`, conditioned on `aws:ResourceTag/Name = cv-generator-security-group`. |
| `EC2ElasticIPManage` | Associating, disassociating, and releasing the pinned Elastic IP (`eipalloc-0dd0e016f519dbc0e`) during normal runs and instance replacement. |
| `EC2ElasticIPInstanceAssociation` | Instance-side resource check for `ec2:AssociateAddress` on instances tagged `Name = cv-generator-instance`. |
| `EC2ElasticIPNetworkInterface` | ENI-side resource check for `ec2:AssociateAddress` and `ec2:DisassociateAddress` (`AssociateAddress` remains limited to `eipalloc-0dd0e016f519dbc0e` via `EC2ElasticIPManage`). |
| `EC2ElasticIPDisassociateAfterReplace` | Allows `ec2:DisassociateAddress` on `arn:aws:ec2:ap-south-1:111766607077:*/*`, which AWS evaluates when Terraform's `aws_eip` disassociates the old association during `-replace=aws_instance.cv_generator`. |
| `EC2ElasticIPAllocate` | Allocating a new Elastic IP if ever needed, requiring request tag `Name = cv-generator-eip`. |
| `IAMReadCvGenerator` | Terraform refresh of `role/cv-generator-*`, `instance-profile/cv-generator-*`, and `policy/cv-generator-*`. |
| `IAMManageCvGeneratorRoles` | Terraform managing `role/cv-generator-ec2-role` only (create/delete/update/tag/inline policies; `iam:UpdateAssumeRolePolicy` excluded). |
| `IAMAttachCvGeneratorPolicies` | Terraform attaching/detaching managed policies on `role/cv-generator-ec2-role`, restricted via `ArnEquals` on `iam:PolicyARN` to `cv-generator-app-s3` and `cv-generator-ec2-ssm-agent`. |
| `IAMManageCvGeneratorPolicies` | Terraform managing `cv-generator-app-s3` and `cv-generator-ec2-ssm-agent` policy versions and tags only. |
| `IAMManageCvGeneratorInstanceProfiles` | Terraform managing `instance-profile/cv-generator-ec2-profile` and its role membership only. |
| `IAMPassEc2Role` | Passing `cv-generator-ec2-role` to `ec2.amazonaws.com` during `RunInstances`. |
| `IAMDenySelfModification` | Explicit `Deny` on `iam:*` for `role/cv-generator-prod-deploy` so the deploy role can never inspect or modify itself despite matching `role/cv-generator-*`. |
| `KMSViaEC2ForEBS` | Encrypting/decrypting the default `aws/ebs` KMS key when EC2 provisions the encrypted `gp3` root volume (`kms:ViaService = ec2.ap-south-1.amazonaws.com`). |
| `SSMSendCommandDocument` | Allowing `ssm:SendCommand` to run only the AWS-managed `AWS-RunShellScript` document in `ap-south-1`. |
| `SSMSendCommandInstance` | Allowing `ssm:SendCommand` only on `ap-south-1` instances tagged `ssm:resourceTag/Name = cv-generator-instance` (continues working across instance replacements). |
| `SSMCommandStatusAndCancel` | Polling SSM online status (`DescribeInstanceInformation`), reading command output (`GetCommandInvocation`, `ListCommandInvocations`), and cancelling pending commands on failure (`CancelCommand`). Uses `Resource: "*"` because `DescribeInstanceInformation`, `GetCommandInvocation`, and `ListCommandInvocations` do not support resource-level permissions. |

## Known residual risk

Anyone who can deploy to `Production` can change the contents of `cv-generator-app-s3` / `cv-generator-ec2-ssm-agent` or `cv-generator-ec2-role`'s inline policies to anything (e.g., `"Action": "*"`) and then execute commands on the EC2 instance via SSM, so a `Production` deploy is **effectively account-admin**.

This is still far better than AWS root keys. The deploy role itself has no billing or account-level control, no IAM user management and no write access to other roles; the escalation path above reaches account admin, but not root-only actions. Its credentials are short-lived and can only be obtained from the `Production` GitHub environment.

Until the permissions boundary below exists, the real control is who can get code into `new-feature-branch`: branch protection on that branch plus the `Production` environment's deployment-branch rule.

The real fix is a manually created **permissions boundary** attached to `cv-generator-ec2-role` and enforced via `iam:PermissionsBoundary` conditions on the deploy role — tracked as a follow-up.
