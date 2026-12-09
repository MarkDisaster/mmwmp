#!/bin/bash
set -euo pipefail
IFS=$'\n\t'

ALLOWED_DOMAINS=(
   "registry.npmjs.org"            # pnpm and npm packages, Claude Code updates
   "api.anthropic.com"             # Claude API
   "claude.ai"                     # sign-in with a Claude account
   "platform.claude.com"           # sign-in with a Console account
   "binaries.prisma.sh"            # Prisma CLI engines
   "marketplace.visualstudio.com"  # VS Code extensions
   "vscode.blob.core.windows.net"
   "update.code.visualstudio.com"
)

DOCKER_DNS_RULES=$(iptables-save -t nat | grep "127\.0\.0\.11" || true)

iptables -F
iptables -X
iptables -t nat -F
iptables -t nat -X
iptables -t mangle -F
iptables -t mangle -X
ipset destroy allowed-domains 2>/dev/null || true

if [ -n "$DOCKER_DNS_RULES" ]; then
   echo "Restoring Docker DNS rules..."
   iptables -t nat -N DOCKER_OUTPUT 2>/dev/null || true
   iptables -t nat -N DOCKER_POSTROUTING 2>/dev/null || true
   echo "$DOCKER_DNS_RULES" | xargs -L 1 iptables -t nat
fi

iptables -A OUTPUT -p udp --dport 53 -j ACCEPT
iptables -A INPUT -p udp --sport 53 -j ACCEPT
iptables -A INPUT -i lo -j ACCEPT
iptables -A OUTPUT -o lo -j ACCEPT

ipset create allowed-domains hash:net

echo "Fetching GitHub IP ranges..."
gh_ranges=$(curl -s https://api.github.com/meta)
if [ -z "$gh_ranges" ]; then
   echo "ERROR: Failed to fetch GitHub IP ranges"
   exit 1
fi
if ! echo "$gh_ranges" | jq -e '.web and .api and .git' >/dev/null; then
   echo "ERROR: GitHub API response missing required fields"
   exit 1
fi
while read -r cidr; do
   if [[ ! "$cidr" =~ ^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}/[0-9]{1,2}$ ]]; then
      echo "ERROR: Invalid CIDR range from GitHub meta: $cidr"
      exit 1
   fi
   ipset add allowed-domains "$cidr"
done < <(echo "$gh_ranges" | jq -r '(.web + .api + .git)[]' | aggregate -q)

for domain in "${ALLOWED_DOMAINS[@]}"; do
   echo "Resolving $domain..."
   ips=$(dig +noall +answer A "$domain" | awk '$4 == "A" {print $5}')
   if [ -z "$ips" ]; then
      echo "ERROR: Failed to resolve $domain"
      exit 1
   fi
   while read -r ip; do
      if [[ ! "$ip" =~ ^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$ ]]; then
         echo "ERROR: Invalid IP from DNS for $domain: $ip"
         exit 1
      fi
      ipset add -exist allowed-domains "$ip"
   done < <(echo "$ips")
done

HOST_IP=$(ip route | grep default | cut -d" " -f3)
if [ -z "$HOST_IP" ]; then
   echo "ERROR: Failed to detect host IP"
   exit 1
fi
HOST_NETWORK=$(echo "$HOST_IP" | sed "s/\.[0-9]*$/.0\/24/")
iptables -A INPUT -s "$HOST_NETWORK" -j ACCEPT
iptables -A OUTPUT -d "$HOST_NETWORK" -j ACCEPT

iptables -P INPUT DROP
iptables -P FORWARD DROP
iptables -P OUTPUT DROP
iptables -A INPUT -m state --state ESTABLISHED,RELATED -j ACCEPT
iptables -A OUTPUT -m state --state ESTABLISHED,RELATED -j ACCEPT
iptables -A OUTPUT -m set --match-set allowed-domains dst -j ACCEPT
iptables -A OUTPUT -j REJECT --reject-with icmp-admin-prohibited

if command -v ip6tables >/dev/null && ip6tables -L >/dev/null 2>&1; then
   ip6tables -F
   ip6tables -A INPUT -i lo -j ACCEPT
   ip6tables -A OUTPUT -o lo -j ACCEPT
   ip6tables -P INPUT DROP
   ip6tables -P FORWARD DROP
   ip6tables -P OUTPUT DROP
fi

echo "Verifying firewall rules..."
if curl --connect-timeout 5 https://example.com >/dev/null 2>&1; then
   echo "ERROR: Firewall verification failed - was able to reach https://example.com"
   exit 1
fi
if ! curl --connect-timeout 5 https://api.github.com/zen >/dev/null 2>&1; then
   echo "ERROR: Firewall verification failed - unable to reach https://api.github.com"
   exit 1
fi
echo "Firewall configuration complete"
