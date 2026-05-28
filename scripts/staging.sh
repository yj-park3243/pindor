#!/bin/bash
# 스테이징 EC2 제어 + Route53 자동 업데이트
#
# 사용:
#   bash scripts/staging.sh start    # EC2 켜고 Route53 A 레코드 자동 업데이트
#   bash scripts/staging.sh stop     # EC2 끔 (EBS만 과금 ~$1/월)
#   bash scripts/staging.sh status   # 현재 상태 + IP + DNS 확인
#
# 전제: AWS CLI 프로파일 'spots' 설정, jq 설치
set -euo pipefail

INSTANCE_ID="i-0d39d5726a423cd3c"
HOSTED_ZONE="Z08458902PQKMTI4IH2OT"
DOMAIN="api-staging.pins.kr"
PROFILE="spots"
REGION="ap-northeast-2"

aws_ec2() { AWS_PROFILE="$PROFILE" AWS_REGION="$REGION" aws ec2 "$@"; }
aws_r53() { AWS_PROFILE="$PROFILE" AWS_REGION="$REGION" aws route53 "$@"; }

get_state() {
  aws_ec2 describe-instances --instance-ids "$INSTANCE_ID" \
    --query 'Reservations[0].Instances[0].State.Name' --output text
}

get_public_ip() {
  aws_ec2 describe-instances --instance-ids "$INSTANCE_ID" \
    --query 'Reservations[0].Instances[0].PublicIpAddress' --output text
}

update_dns() {
  local ip="$1"
  local change
  change=$(cat <<JSON
{"Changes":[{"Action":"UPSERT","ResourceRecordSet":{"Name":"$DOMAIN","Type":"A","TTL":60,"ResourceRecords":[{"Value":"$ip"}]}}]}
JSON
  )
  aws_r53 change-resource-record-sets --hosted-zone-id "$HOSTED_ZONE" \
    --change-batch "$change" --query 'ChangeInfo.Status' --output text
}

case "${1:-status}" in
  start)
    state=$(get_state)
    if [ "$state" = "running" ]; then
      echo "[start] 이미 running"
    else
      echo "[start] EC2 시작..."
      aws_ec2 start-instances --instance-ids "$INSTANCE_ID" --query 'StartingInstances[0].CurrentState.Name' --output text
      echo -n "[start] running 대기"
      until [ "$(get_state)" = "running" ]; do echo -n "."; sleep 3; done
      echo " ✓"
    fi
    ip=$(get_public_ip)
    echo "[start] Public IP: $ip"
    current_dns=$(dig +short "$DOMAIN" @8.8.8.8 | head -1)
    if [ "$current_dns" = "$ip" ]; then
      echo "[start] DNS 이미 일치"
    else
      echo "[start] Route53 업데이트 ($current_dns → $ip)..."
      update_dns "$ip"
      echo "[start] DNS 전파 1-2분 대기 필요"
    fi
    echo "[start] 완료. https://$DOMAIN/health 로 확인"
    ;;
  stop)
    state=$(get_state)
    if [ "$state" = "stopped" ]; then
      echo "[stop] 이미 stopped"
    else
      echo "[stop] EC2 종료..."
      aws_ec2 stop-instances --instance-ids "$INSTANCE_ID" --query 'StoppingInstances[0].CurrentState.Name' --output text
    fi
    ;;
  status)
    state=$(get_state)
    echo "State: $state"
    if [ "$state" = "running" ]; then
      ip=$(get_public_ip)
      dns_ip=$(dig +short "$DOMAIN" @8.8.8.8 | head -1)
      echo "EC2 IP: $ip"
      echo "DNS IP: $dns_ip"
      [ "$ip" = "$dns_ip" ] && echo "DNS: ✓ 일치" || echo "DNS: ✗ 불일치 — 'bash scripts/staging.sh start' 로 재동기"
      health=$(curl -s -o /dev/null -w "%{http_code}" --max-time 5 "https://$DOMAIN/health" || echo "000")
      echo "Health: $health"
    fi
    ;;
  *)
    echo "사용법: $0 {start|stop|status}"
    exit 1
    ;;
esac
