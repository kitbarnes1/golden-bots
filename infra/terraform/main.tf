locals {
  hostname   = "${var.subdomain}.${var.domain}"
  ssm_prefix = "/${var.name}"
}

data "aws_caller_identity" "current" {}

# ------------------------------------------------------------------ images

resource "aws_ecr_repository" "app" {
  name                 = var.name
  image_tag_mutability = "MUTABLE"
  force_delete         = true

  image_scanning_configuration {
    scan_on_push = true
  }
}

resource "aws_ecr_lifecycle_policy" "app" {
  repository = aws_ecr_repository.app.name
  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Keep the last 15 images"
      selection = {
        tagStatus   = "any"
        countType   = "imageCountMoreThan"
        countNumber = 15
      }
      action = { type = "expire" }
    }]
  })
}

# ----------------------------------------------------------------- backups

resource "aws_s3_bucket" "backups" {
  bucket_prefix = "${var.name}-backups-"
}

resource "aws_s3_bucket_public_access_block" "backups" {
  bucket                  = aws_s3_bucket.backups.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_lifecycle_configuration" "backups" {
  bucket = aws_s3_bucket.backups.id

  rule {
    id     = "expire-old-backups"
    status = "Enabled"
    filter {
      prefix = "backups/"
    }
    expiration {
      days = var.backup_retention_days
    }
  }
}

# ----------------------------------------------------------------- secrets
# The instance renders these into env files on every deploy (see deploy.sh).

resource "aws_ssm_parameter" "app" {
  for_each = merge(
    {
      OPENROUTER_API_KEY = var.openrouter_api_key
      ADMIN_PASSWORD     = var.admin_password
      PUBLIC_URL         = "https://${local.hostname}"
    },
    var.extra_app_env,
  )

  name  = "${local.ssm_prefix}/app/${each.key}"
  type  = "SecureString"
  value = each.value
}

resource "aws_ssm_parameter" "tunnel_token" {
  name  = "${local.ssm_prefix}/tunnel/TUNNEL_TOKEN"
  type  = "SecureString"
  value = data.cloudflare_zero_trust_tunnel_cloudflared_token.app.token
}

# ------------------------------------------------------------------- host
# Golden Balls runs on a server it shares with other apps (see
# var.host_instance_id) instead of paying for its own server, disks and public
# IP. It needs nothing inbound: the Cloudflare Tunnel dials out.

data "aws_instance" "host" {
  instance_id = var.host_instance_id
}

data "aws_iam_instance_profile" "host" {
  name = data.aws_instance.host.iam_instance_profile
}

# What the app needs on the host, added to the host's own role: pull our image,
# read our settings and setup script, and write backups.
resource "aws_iam_role_policy" "host" {
  name = "${var.name}-on-host"
  role = data.aws_iam_instance_profile.host.role_name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["ecr:GetAuthorizationToken"]
        Resource = "*"
      },
      {
        Effect   = "Allow"
        Action   = ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer", "ecr:BatchCheckLayerAvailability"]
        Resource = aws_ecr_repository.app.arn
      },
      {
        Effect   = "Allow"
        Action   = ["ssm:GetParametersByPath", "ssm:GetParameters", "ssm:GetParameter"]
        Resource = "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter${local.ssm_prefix}/*"
      },
      {
        Effect   = "Allow"
        Action   = ["s3:PutObject"]
        Resource = "${aws_s3_bucket.backups.arn}/backups/*"
      },
    ]
  })
}

locals {
  host_setup = templatefile("${path.module}/host-setup.sh.tftpl", {
    region          = var.aws_region
    ssm_prefix      = local.ssm_prefix
    registry        = split("/", aws_ecr_repository.app.repository_url)[0]
    repository_url  = aws_ecr_repository.app.repository_url
    backup_bucket   = aws_s3_bucket.backups.bucket
    data_dir        = var.host_data_dir
    compose_version = "v2.40.3"
    cloudflared     = "cloudflare/cloudflared:2026.12.2@sha256:1984c699f48667554b8249e4f4953bf3d217ec20a9f6974a3770fb79712087e4"
  })
}

# Every deploy fetches and runs this before deploy.sh, so a new or replaced host
# sets itself up. No secrets in it: those stay in the SecureString parameters.
resource "aws_ssm_parameter" "host_setup" {
  name  = "${local.ssm_prefix}/setup/script"
  type  = "String"
  tier  = length(local.host_setup) > 4096 ? "Advanced" : "Standard"
  value = local.host_setup
}
