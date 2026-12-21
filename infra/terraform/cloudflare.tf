# A Cloudflare Tunnel publishes the app at https://<subdomain>.<domain> with
# Cloudflare's TLS. cloudflared on the instance dials out, so the server has no
# public ports at all.

resource "random_bytes" "tunnel_secret" {
  length = 32
}

resource "cloudflare_zero_trust_tunnel_cloudflared" "app" {
  account_id    = var.cloudflare_account_id
  name          = var.name
  config_src    = "cloudflare"
  tunnel_secret = random_bytes.tunnel_secret.base64
}

resource "cloudflare_zero_trust_tunnel_cloudflared_config" "app" {
  account_id = var.cloudflare_account_id
  tunnel_id  = cloudflare_zero_trust_tunnel_cloudflared.app.id

  config = {
    ingress = [
      {
        hostname = local.hostname
        # "app" is the compose service name on the instance.
        service = "http://app:3000"
      },
      {
        service = "http_status:404"
      },
    ]
  }
}

data "cloudflare_zero_trust_tunnel_cloudflared_token" "app" {
  account_id = var.cloudflare_account_id
  tunnel_id  = cloudflare_zero_trust_tunnel_cloudflared.app.id
}

resource "cloudflare_dns_record" "app" {
  zone_id = var.cloudflare_zone_id
  name    = local.hostname
  type    = "CNAME"
  content = "${cloudflare_zero_trust_tunnel_cloudflared.app.id}.cfargotunnel.com"
  proxied = true
  ttl     = 1
  comment = "Golden Balls AI (Cloudflare Tunnel, managed by Terraform)"
}

# Password guessing is stopped at Cloudflare's edge before it reaches the server:
# more than 5 login attempts from one address within 10 seconds are blocked for the
# next 10 seconds. The app has its own, slower limits on top (5 wrong guesses per
# address per 15 minutes, 30 per hour site-wide). The free plan allows one rule like
# this per zone, counted over 10 seconds. Note: this owns the zone's whole rate-limit
# rule list, so any other rate-limit rule for this domain belongs here too.
resource "cloudflare_ruleset" "rate_limit" {
  zone_id     = var.cloudflare_zone_id
  name        = "default"
  description = "Rate limits (managed by Golden Bots Terraform)"
  kind        = "zone"
  phase       = "http_ratelimit"

  rules = [{
    description = "Golden Bots: slow down password guessing"
    expression  = "(http.host eq \"${local.hostname}\" and http.request.uri.path eq \"/api/login\" and http.request.method eq \"POST\")"
    action      = "block"
    enabled     = true
    ratelimit = {
      characteristics     = ["ip.src", "cf.colo.id"]
      period              = 10
      requests_per_period = 5
      mitigation_timeout  = 10
    }
  }]
}
