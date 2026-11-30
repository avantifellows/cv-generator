# AWS Deploy Role (`cv-generator-prod-deploy`)

GitHub Actions deploys production from `new-feature-branch` (`.github/workflows/terraform.yml`) by assuming the IAM role `arn:aws:iam::111766607077:role/cv-generator-prod-deploy` over GitHub OIDC. No long-lived AWS access keys are stored in GitHub.

This role is **created and updated manually** (`ManagedBy=manual`, outside `terraform/`), matching the convention used by other Avanti Fellows projects. It uses the existing account OIDC provider `arn:aws:iam::111766607077:oidc-provider/token.actions.githubusercontent.com` and trusts only `repo:avantifellows/cv-generator:environment:Production` (never `pull_request` refs). No permissions boundary is attached; permissions live in a single inline policy named `deploy`.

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

> **Note:** If Elastic IP `eipalloc-0dd0e016f519dbc0e` is ever replaced with a new allocation, update its ARN in `deploy/aws/cv-generator-prod-deploy-policy.json` and re-run `put-role-policy`.

## Inline policy statements (`deploy`)

Actions are scoped by ARN and condition keys wherever AWS supports resource-level permissions. Actions marked `*` below do not support resource-level permissions in AWS IAM (or, for `ssm:CancelCommand`, are grouped with status reads on `*` as required by the workflow).

| Sid | What needs it |
| --- | --- |
| `S3BucketConfig` | Terraform backend init and Terraform refresh/apply on both `cv-generator-terraform-state-moh8l579` and `avantifellows-cv-generator-storage` (versioning, encryption, public access block, tags). No `s3:DeleteBucket`. |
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
| `EC2SecurityGroupManage` | Managing ingress/egress rules, deleting, or attaching the security group during `RunInstances`, conditioned on `aws:ResourceTag/Name = cv-generator-security-group`. |
| `EC2ElasticIPManage` | Associating, disassociating, and releasing the pinned Elastic IP (`eipalloc-0dd0e016f519dbc0e`) during normal runs and instance replacement. |
| `EC2ElasticIPInstanceAssociation` | Instance-side resource check for `ec2:AssociateAddress` / `ec2:DisassociateAddress` on instances tagged `Name = cv-generator-instance`. |
| `EC2ElasticIPDisassociateENI` | ENI-side resource check for `ec2:DisassociateAddress` when detaching `eipalloc-0dd0e016f519dbc0e` from an instance's untagged network interface during replacement (cannot detach other EIPs because `elastic-ip` is pinned to `eipalloc-0dd0e016f519dbc0e`). |
| `EC2ElasticIPAllocate` | Allocating a new Elastic IP if ever needed, requiring request tag `Name = cv-generator-eip`. |
| `IAMReadCvGenerator` | Terraform refresh of `role/cv-generator-*`, `instance-profile/cv-generator-*`, and `policy/cv-generator-*`. |
| `IAMManageCvGeneratorRoles` | Terraform managing `cv-generator-ec2-role` (create/delete/update/tag/inline policies). |
| `IAMAttachCvGeneratorPolicies` | Terraform attaching/detaching managed policies on `role/cv-generator-*`, restricted via `iam:PolicyARN` to `policy/cv-generator-*` (blocks attaching AWS-managed policies like `AdministratorAccess`). |
| `IAMManageCvGeneratorPolicies` | Terraform managing `cv-generator-app-s3` and `cv-generator-ec2-ssm-agent` policy versions and tags. |
| `IAMManageCvGeneratorInstanceProfiles` | Terraform managing `cv-generator-ec2-profile` and its role membership. |
| `IAMPassEc2Role` | Passing `cv-generator-ec2-role` to `ec2.amazonaws.com` during `RunInstances`. |
| `IAMDenySelfModification` | Explicit `Deny` on `iam:*` for `role/cv-generator-prod-deploy` so the deploy role can never inspect or modify itself despite matching `role/cv-generator-*`. |
| `KMSViaEC2ForEBS` | Encrypting/decrypting the default `aws/ebs` KMS key when EC2 provisions the encrypted `gp3` root volume (`kms:ViaService = ec2.ap-south-1.amazonaws.com`). |
| `SSMSendCommandDocument` | Allowing `ssm:SendCommand` to run only the AWS-managed `AWS-RunShellScript` document in `ap-south-1`. |
| `SSMSendCommandInstance` | Allowing `ssm:SendCommand` only on `ap-south-1` instances tagged `ssm:resourceTag/Name = cv-generator-instance` (continues working across instance replacements). |
| `SSMCommandStatusAndCancel` | Polling SSM online status (`DescribeInstanceInformation`), reading command output (`GetCommandInvocation`, `ListCommandInvocations`), and cancelling pending commands on failure (`CancelCommand`). Uses `Resource: "*"` because `DescribeInstanceInformation`, `GetCommandInvocation`, and `ListCommandInvocations` do not support resource-level permissions. |

## Known residual risk

Terraform manages `cv-generator-ec2-role` and the `cv-generator-*` IAM policies attached to it, and the workflow can run shell commands on the EC2 instance via SSM (`AWS-RunShellScript`). Anyone who can trigger a `Production` deploy could therefore modify the EC2 role's `cv-generator-*` policies (or inline policies) and run commands on the instance with those permissions.

The real security boundary is **branch protection on `new-feature-branch`** combined with **GitHub `Production` environment protection rules** (restricting deployments to `new-feature-branch` and requiring approval where desired).
