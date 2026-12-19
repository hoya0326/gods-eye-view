# 허니팟 서버 (계획서 7.4)

Cowrie(SSH/Telnet 허니팟)에 들어온 공격을 국가·도시 단위로 집계해, 로컬 지구본의 **허니팟 공격** 레이어에 호(arc)로 그린다.

```text
[격리 VM]  Cowrie :22/:23 ─ cowrie.json ─ collector.py(1분) ─ attacks.sqlite ─ api.py 127.0.0.1:8022
                                                                                  │ SSH 터널
[내 PC]    npm run dev ─ /api/kr/honeypot (server/providers/kr/honeypot.js) ─ 지구본 레이어
```

- 공격자 IP 원본은 **VM의 SQLite에만** 있다. `api.py`는 국가·도시·건수만 내보낸다.
- 원시 행은 30일 뒤 지운다 (`RAW_RETENTION_DAYS`).
- 집계 API는 인터넷에 열지 않는다. `127.0.0.1`에만 열고 SSH 터널로 가져온다. 도메인·인증서가 필요 없다 (0원 원칙).

## 0. 시작 전 확인 (계정 주인이 할 일)

1. **클라우드 약관**에서 허니팟 운영이 허용되는지 확인한다. 허용이 분명하지 않으면 그 업체에 띄우지 않는다.
2. VM은 **집·학교 네트워크가 아닌 클라우드**에 1대: 깃허브 학생 개발자 팩 크레딧 또는 상시 무료 VM (계획서 부록 B). Ubuntu 24.04, 1 vCPU / 1 GB면 충분하다.
3. 이 VM에는 개인 자료, 다른 프로젝트의 키를 두지 않는다.
4. GeoIP: MaxMind 무료 계정을 만들고 GeoLite2-City 라이선스 키를 받는다.

## 1. 관리용 SSH 포트 옮기기 (가장 먼저)

허니팟이 22번을 써야 하므로, 진짜 관리 SSH는 다른 포트로 옮기고 **내 IP만** 허용한다.

```bash
# 예: 관리 포트 22222. 키 로그인만 허용
sudo sed -i 's/^#\?Port .*/Port 22222/' /etc/ssh/sshd_config
sudo sed -i 's/^#\?PasswordAuthentication .*/PasswordAuthentication no/' /etc/ssh/sshd_config
sudo systemctl restart ssh   # 창을 닫기 전에 새 창에서 ssh -p 22222 접속부터 확인!
```

클라우드 콘솔의 방화벽(보안 그룹)에서:

| 포트 | 출발지 | 용도 |
|---|---|---|
| 22222/tcp | **내 IP만** | 관리 SSH, SSH 터널 |
| 22/tcp, 23/tcp | 0.0.0.0/0 | 허니팟 (아래에서 Cowrie 2222/2223으로 넘김) |
| 8022 | **열지 않음** | 집계 API는 127.0.0.1 전용 |

VM에서 바깥으로 나가는 연결도 막아, 혹시 탈취돼도 공격 발판이 되기 어렵게 한다 (업데이트용 80/443, DNS만 허용):

```bash
sudo ufw default deny incoming
sudo ufw default deny outgoing
sudo ufw allow out 53 && sudo ufw allow out 80/tcp && sudo ufw allow out 443/tcp
sudo ufw allow 22222/tcp && sudo ufw allow 22/tcp && sudo ufw allow 23/tcp
sudo ufw allow 2222/tcp && sudo ufw allow 2223/tcp
sudo ufw enable
```

## 2. Cowrie 설치

공식 문서(https://docs.cowrie.org/en/latest/INSTALL.html)를 따른다. 요약:

```bash
sudo apt update && sudo apt install -y git python3-venv libssl-dev libffi-dev build-essential
sudo adduser --disabled-password --gecos '' cowrie
sudo -iu cowrie bash -c '
  git clone https://github.com/cowrie/cowrie && cd cowrie
  python3 -m venv cowrie-env && . cowrie-env/bin/activate
  pip install -U pip && pip install -e .
  cp etc/cowrie.cfg.dist etc/cowrie.cfg'
# etc/cowrie.cfg 의 [telnet] 섹션에서 enabled = true 로 직접 바꾼다.
sudo -iu cowrie bash -c 'cd cowrie && . cowrie-env/bin/activate && cowrie start'
# 22/23 → Cowrie 2222/2223 (root 권한 없이 낮은 포트를 받기 위함)
sudo iptables -t nat -A PREROUTING -p tcp --dport 22 -j REDIRECT --to-port 2222
sudo iptables -t nat -A PREROUTING -p tcp --dport 23 -j REDIRECT --to-port 2223
sudo apt install -y iptables-persistent   # 재부팅 후에도 유지
```

- 로그: `/home/cowrie/cowrie/var/log/cowrie/cowrie.json` (JSON 출력은 기본으로 켜져 있다).
- 공격자가 내려받으려 한 파일은 `var/lib/cowrie/downloads/`에 해시 이름으로 격리된다. **절대 실행하지 않는다.** 수집기는 건수만 센다.

## 3. 수집기와 API 설치

```bash
sudo mkdir -p /opt/gev-honeypot /var/lib/gev-honeypot
sudo cp collector.py api.py report.py /opt/gev-honeypot/
sudo python3 -m venv /opt/gev-honeypot/venv
sudo /opt/gev-honeypot/venv/bin/pip install geoip2
sudo chown -R cowrie: /var/lib/gev-honeypot
```

GeoLite2-City 받기 (주 1회 갱신은 MaxMind `geoipupdate`로 자동화할 수 있다):

```bash
curl -sSL -o /tmp/geo.tgz "https://download.maxmind.com/app/geoip_download?edition_id=GeoLite2-City&license_key=$MAXMIND_KEY&suffix=tar.gz"
tar -xzf /tmp/geo.tgz -C /tmp && sudo cp /tmp/GeoLite2-City_*/GeoLite2-City.mmdb /var/lib/gev-honeypot/
```

설정 파일 `/etc/gev-honeypot.env` (`sudo chmod 600`, 소유자 root: systemd가 읽는다):

```bash
COWRIE_LOG=/home/cowrie/cowrie/var/log/cowrie/cowrie.json
HONEYPOT_DB=/var/lib/gev-honeypot/attacks.sqlite
GEOIP_DB=/var/lib/gev-honeypot/GeoLite2-City.mmdb
RAW_RETENTION_DAYS=30
HONEYPOT_API_TOKEN=   # openssl rand -hex 32 의 결과
HONEYPOT_API_PORT=8022
HONEYPOT_LAT=37.57    # VM이 있는 리전의 대략적 위치 (호의 도착점)
HONEYPOT_LON=126.98
HONEYPOT_LABEL=Seoul
```

systemd 서비스 두 개:

```ini
# /etc/systemd/system/gev-collector.service
[Unit]
Description=GEV honeypot collector
[Service]
User=cowrie
EnvironmentFile=/etc/gev-honeypot.env
ExecStart=/opt/gev-honeypot/venv/bin/python /opt/gev-honeypot/collector.py --interval 60
Restart=always
[Install]
WantedBy=multi-user.target
```

```ini
# /etc/systemd/system/gev-api.service
[Unit]
Description=GEV honeypot aggregate API (localhost only)
[Service]
User=cowrie
EnvironmentFile=/etc/gev-honeypot.env
ExecStart=/opt/gev-honeypot/venv/bin/python /opt/gev-honeypot/api.py
Restart=always
[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now gev-collector gev-api
curl -s -H "Authorization: Bearer <토큰>" 'http://127.0.0.1:8022/v1/attacks?hours=24' | head -c 400
```

### 주간 보고서 (선택)

`report.py`는 지난주(월~일, 한국 시간)를 HTML 한 장으로 만든다: 종류별 건수와 지난주 대비 증감, 날짜별 막대그래프, 공격이 많이 온 나라 5곳. IP 원본은 넣지 않는다. 매주 월요일 09:10에 돌리는 타이머:

```ini
# /etc/systemd/system/gev-report.service
[Unit]
Description=GEV honeypot weekly report
[Service]
Type=oneshot
User=cowrie
EnvironmentFile=/etc/gev-honeypot.env
Environment=REPORT_DIR=/var/lib/gev-honeypot/reports
ExecStart=/opt/gev-honeypot/venv/bin/python /opt/gev-honeypot/report.py
```

```ini
# /etc/systemd/system/gev-report.timer
[Unit]
Description=GEV honeypot weekly report, Monday 09:10 KST
[Timer]
OnCalendar=Mon *-*-* 09:10:00 Asia/Seoul
Persistent=true
[Install]
WantedBy=timers.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now gev-report.timer
sudo systemctl start gev-report   # 지금 한 번 만들어 보기
# 로컬 PC로 가져오기 (브라우저로 열고, 인쇄 → PDF로 저장하면 발표 자료가 된다)
scp -P 22222 'ubuntu@<VM 공인 IP>:/var/lib/gev-honeypot/reports/*.html' .
```

지난 주를 다시 만들려면 `report.py --week 2026-W51`. 원시 행은 `RAW_RETENTION_DAYS`(기본 30일)만 남으므로 그보다 오래된 주는 만들 수 없다. 지난주 대비 증감은 지난주 전체가 DB에 있을 때만 나온다 (처음 두 주는 "지난주 자료 없음").

## 4. 로컬 PC에서 연결

SSH 터널 (켜 두는 동안만 지구본에 데이터가 들어온다):

```bash
ssh -N -p 22222 -L 8022:127.0.0.1:8022 ubuntu@<VM 공인 IP>
```

저장소의 `.env`에 (서버 전용, 브라우저로 가지 않는다):

```bash
HONEYPOT_API_URL=http://127.0.0.1:8022
HONEYPOT_API_TOKEN=<VM과 같은 토큰>
```

`npm run dev` 후 레이어 패널의 **Other layers → 허니팟 공격**을 켠다. 토큰이 없으면 `no_key`, 터널이 끊기면 `error`를 표시한다.

## 5. 운영 점검

- **디스크 경보:** 로그가 빨리 쌓인다. Cowrie 로그 로테이션(`logrotate`)을 켜고, 클라우드 콘솔에서 디스크 80% 경보를 건다. 수집기는 로테이션을 감지해 새 파일 처음부터 읽는다.
- **정기 업데이트:** `unattended-upgrades` 켜기, Cowrie는 한 달에 한 번 `git pull`.
- **로그 감시:** `journalctl -u gev-collector -u gev-api` 에 오류가 없는지 주 1회 확인.
- **의심스러우면 지운다:** 관리 포트로 모르는 로그인이 보이면 VM을 통째로 삭제하고 새로 만든다. 이 VM에는 지켜야 할 자료가 없다.

## API

`GET /v1/attacks?hours=24` (1~168), `Authorization: Bearer <토큰>`

```json
{
  "generatedAt": "2026-12-18T12:00:00Z",
  "windowHours": 24,
  "honeypot": { "lat": 37.57, "lon": 126.98, "label": "Seoul" },
  "totals": { "events": 10, "uniqueSources": 4, "unlocated": 1 },
  "origins": [
    { "country": "China", "countryCode": "CN", "city": "Beijing", "lat": 39.9, "lon": 116.41,
      "connects": 2, "loginFailures": 2, "loginSuccesses": 1, "commands": 1, "downloads": 1,
      "total": 7, "uniqueSources": 2, "lastSeen": "2026-12-18T10:05:03Z" }
  ]
}
```

## 테스트

```bash
python3 -m unittest discover -s honeypot/tests -v   # 표준 라이브러리만, geoip2 불필요 (collector·api·report)
```
