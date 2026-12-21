variable "aws_region" {
  description = "AWS region to run in."
  type        = string
  default     = "eu-west-2"
}

variable "name" {
  description = "Name prefix for resources."
  type        = string
  default     = "golden-balls"
}

variable "host_instance_id" {
  description = "Existing EC2 instance that runs Golden Balls alongside other apps (it needs Docker and the SSM agent). Golden Balls no longer has a server of its own."
  type        = string
}

variable "host_data_dir" {
  description = "Directory on the host for the SQLite database. Put it on a volume that survives instance replacement."
  type        = string
  default     = "/opt/scalper/data/golden-balls"
}

variable "domain" {
  description = "Your Cloudflare zone, e.g. example.com."
  type        = string
}

variable "subdomain" {
  description = "The app is served at <subdomain>.<domain>."
  type        = string
  default     = "goldenbots"
}

variable "cloudflare_account_id" {
  description = "Cloudflare account id (dashboard sidebar, or the URL)."
  type        = string
}

variable "cloudflare_zone_id" {
  description = "Zone id of the domain (Cloudflare dashboard > domain > Overview)."
  type        = string
}

variable "openrouter_api_key" {
  description = "OpenRouter API key (https://openrouter.ai/keys). Consider giving it a credit limit."
  type        = string
  sensitive   = true
}

variable "admin_password" {
  description = "Password needed to start, stop and delete games. Viewing is public."
  type        = string
  sensitive   = true

  validation {
    condition     = length(var.admin_password) >= 8
    error_message = "Use an admin password of at least 8 characters."
  }
}

variable "extra_app_env" {
  description = "Other app settings, e.g. { AUTOPLAY_INTERVAL_MINUTES = \"120\", MAX_CONCURRENT_GAMES = \"2\" }."
  type        = map(string)
  default     = {}
}

variable "github_oidc_subject_prefix" {
  description = <<-EOT
    Start of the "sub" claim in your repo's GitHub OIDC tokens: only this repo can
    deploy. Repos using GitHub's immutable subjects identify themselves by id
    ("repo:owner@123/name@456"); older ones by name ("repo:owner/name"). Check with:
    gh api repos/OWNER/REPO/actions/oidc/customization/sub
    It includes the repo's name, so update it (and apply) if you rename the repo.
  EOT
  type        = string
}

variable "github_deploy_branch" {
  description = "Branch whose pushes may deploy."
  type        = string
  default     = "main"
}

variable "create_github_oidc_provider" {
  description = "Create the GitHub Actions OIDC provider. Set false if your AWS account already has one."
  type        = bool
  default     = true
}

variable "backup_retention_days" {
  description = "How long nightly database backups are kept in S3."
  type        = number
  default     = 90
}
