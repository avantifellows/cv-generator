# CV Generator EC2 Deployment

This terraform configuration deploys the CV Generator FastAPI application on a single EC2 instance with nginx reverse proxy.

## Architecture

- **EC2 Instance**: t3.small Ubuntu 22.04 LTS
- **Elastic IP**: Static IP address for the instance
- **Security Group**: Allows SSH (22), HTTP (80), HTTPS (443), and FastAPI (8000)
- **Nginx**: Reverse proxy from port 80 to FastAPI on port 8000
- **SystemD**: Service management for FastAPI application
- **Cloudflare DNS**: A record pointing to the Elastic IP

## Prerequisites

1. **AWS CLI configured** with your credentials
2. **AWS Key Pair**: Existing key pair "AvantiFellows" in your AWS account
3. **Cloudflare API Token**: For DNS management. Create one with the "Edit zone DNS" template, limited to this zone
4. **Git Repository**: Your CV generator code should be accessible via git clone

## Setup Instructions

### 1. Configure Variables

Copy the example variables file and fill in your values:

```bash
cp terraform.tfvars.example terraform.tfvars
```

Edit `terraform.tfvars` with your values:

```bash
# AWS Configuration
aws_region = "ap-south-1"
project_name = "cv-generator"
instance_type = "t3.small"

# AWS Key Pair Name (existing key pair in your AWS account)
key_pair_name = "AvantiFellows"

# Git Repository URL
repo_url = "https://github.com/your-username/cv-generator.git"

# Cloudflare Configuration
cloudflare_api_token = "your-cloudflare-api-token"
cloudflare_zone_name = "avantifellows.org"
domain = "cv-generator"
```

### 2. Ensure SSH Key Access

Make sure you have the private key file for the "AvantiFellows" key pair:
- The private key should be at `~/.ssh/AvantiFellows.pem`
- Set proper permissions: `chmod 400 ~/.ssh/AvantiFellows.pem`

### 3. Deploy Infrastructure

```bash
# Initialize terraform
terraform init

# Plan the deployment
terraform plan

# Apply the changes
terraform apply
```

### 4. Access Your Application

After deployment completes, terraform will output:

- **instance_public_ip**: The Elastic IP address
- **ssh_command**: Command to SSH into the instance
- **application_url**: Direct IP access URL
- **custom_domain_url**: Your custom domain URL

Example output:
```
instance_public_ip = "13.127.XXX.XXX"
ssh_command = "ssh -i ~/.ssh/AvantiFellows.pem ubuntu@13.127.XXX.XXX"
application_url = "http://13.127.XXX.XXX"
custom_domain_url = "http://cv-generator.avantifellows.org"
```

## Instance Setup Details

The EC2 instance is automatically configured with:

1. **System packages**: Python 3.11, nginx, git, Node.js
2. **Application setup**: 
   - Clones your repository to `/home/cvapp/app`
   - Creates Python virtual environment
   - Installs dependencies from requirements.txt
   - Installs Playwright with Chromium browser
3. **Service configuration**:
   - SystemD service for FastAPI app
   - Nginx reverse proxy configuration
4. **Health monitoring**: Health check script at `/home/cvapp/health-check.sh`

## How deploys work

Production deploys are driven by `.github/workflows/terraform.yml` without rebooting the EC2 instance:

1. A push to `main` triggers the workflow (serialized via `concurrency: deploy-production`). *(The production branch was renamed from `new-feature-branch` to `main` on 30 Nov 2026; the previous July 2025 `main` history is preserved in `archive/main-2025-07`.)*
2. Terraform runs `plan` and `apply`.
3. Once the instance is `Online` in AWS Systems Manager, the workflow sends `scripts/deploy_on_server.sh` via SSM Run Command (`AWS-RunShellScript`) with the exact triggering commit SHA. If SSM does not come online within 5 minutes, the workflow falls back to a one-time EC2 reboot and waits for SSM registration. Note that the very first deploy after attaching the custom SSM agent IAM policy (`cv-generator-ec2-ssm-agent`) will most likely take this one-time reboot fallback, because the SSM agent waits 25–30 minutes before retrying after an `AccessDenied` (longer than the 5-minute wait).
4. On the server, `scripts/deploy_on_server.sh` acquires an exclusive lock (`/run/cv-generator-deploy.lock` via `flock`) so concurrent CI and manual deploys cannot overlap, waits up to 20 minutes for any in-progress `cloud-init` run, records the current commit, fetches all remote branches from `origin` (with `--prune`), verifies the target commit exists, and resets `/home/cvapp/app` to the exact commit SHA, installs Python dependencies (`pip install -r requirements.txt`) and Chromium if needed, restarts `cv-generator`, and verifies `http://127.0.0.1:8000/health` returns 200 within 60 seconds.
5. **Automatic rollback on failure**: If anything fails after `git reset --hard` (dependency install, service restart, or health check) and the previous commit differs from the target commit, `scripts/deploy_on_server.sh` automatically rolls back to the previous commit, reinstalls its `requirements.txt`, restarts `cv-generator`, checks `/health` for up to 60 seconds, and still exits non-zero so the workflow fails visibly.

`terraform/user_data.sh` is still configured to run on every boot (`scripts-user, always`), so full bootstrapping remains automatic if the server is ever rebooted or replaced, but boots are now rare during normal code deploys.

The workflow runs in the `Production` GitHub environment and authenticates to AWS via GitHub OIDC by assuming the `cv-generator-prod-deploy` IAM role (see [deploy/aws/README.md](../deploy/aws/README.md)). No AWS access keys are stored in GitHub.

### Redeploying by hand

- **Via GitHub Actions**: Trigger the **Terraform Infrastructure** workflow manually from the Actions tab (`workflow_dispatch`) on `main`.
- **Directly on the server via SSM Session Manager**: Start a session (`aws ssm start-session --target <instance-id>`) and run the deploy script as root with the 40-character commit SHA:
  ```bash
  sudo bash /home/cvapp/app/scripts/deploy_on_server.sh <40-char-commit-sha>
  ```

## Monitoring and Troubleshooting

### SSH into the instance:

```bash
ssh -i ~/.ssh/AvantiFellows.pem ubuntu@<ELASTIC_IP>
```

### Check service status:

```bash
# Check FastAPI service
sudo systemctl status cv-generator

# Check nginx
sudo systemctl status nginx

# Run health check
sudo -u cvapp /home/cvapp/health-check.sh
```

### View logs:

```bash
# FastAPI application logs
sudo journalctl -u cv-generator -f

# Nginx logs
sudo tail -f /var/log/nginx/access.log
sudo tail -f /var/log/nginx/error.log

# User data script logs (setup process)
sudo tail -f /var/log/user-data.log
```

### Restart services:

```bash
# Restart FastAPI app
sudo systemctl restart cv-generator

# Restart nginx
sudo systemctl restart nginx
```

## Manual Updates

To update the application code:

```bash
# SSH into the instance
ssh -i ~/.ssh/AvantiFellows.pem ubuntu@<ELASTIC_IP>

# Switch to app user and update code
sudo su - cvapp
cd /home/cvapp/app
git pull origin main

# Install any new dependencies
./venv/bin/pip install -r requirements.txt

# Restart the service
sudo systemctl restart cv-generator
```

## Cleanup

To destroy all resources:

```bash
terraform destroy
```

## Security Notes

- The security group allows access from all IPs (0.0.0.0/0) for HTTP and SSH
- Consider restricting SSH access to your IP address only
- The FastAPI port 8000 is also exposed for debugging; remove if not needed
- Consider setting up HTTPS with Let's Encrypt (certbot is pre-installed)

## Cost Estimate

- **t3.small instance**: ~$15-20/month
- **Elastic IP**: $0 (while attached to running instance)
- **EBS storage**: ~$2/month for 20GB

Total: ~$17-22/month 