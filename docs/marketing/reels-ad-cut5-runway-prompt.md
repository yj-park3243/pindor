# Reels 광고 — CUT 5 Runway 프롬프트 문서

> **목적**: 동네 스포츠 매칭 앱 Reels 광고의 다섯 번째 컷(8~12초, 티어 공개)을 Runway + 모션그래픽으로 제작.
> **러닝타임**: 4초 (가장 긴 컷)
> **사용 모델 권장**: Runway Gen-3 Alpha Turbo + **After Effects (메인)**
> **이전 컷**: [CUT 4 — 해결책 등장](./reels-ad-cut4-runway-prompt.md)

---

## ⚠️ 중요 — 제작 전략

CUT 5는 **거의 100% 모션그래픽** 컷입니다. Runway는 배경 글로우/파티클만 담당합니다.
**메인 작업 = After Effects 또는 CapCut Pro에서 티어 카드 / 전적검색 UI 모션 디자인**.

> 절약 옵션: Figma에서 정적 UI 디자인 → AE 임포트 → 모션만 작업하면 50% 시간 절감.

---

## 1. 컷 컨셉 요약

| 항목 | 내용 |
|---|---|
| **장면** | 4초간 4개 스포츠 티어 카드가 빠르게 지나감 + 전적검색 UI 등장 |
| **감정 톤** | 흥분 → 기대 → 자랑하고 싶은 마음 (롤 전적검색 보는 그 느낌) |
| **카메라** | 카드가 카메라로 푸시되거나 좌→우로 스와이프되는 느낌 |
| **조명** | CUT 4의 네온 톤 유지, 각 티어별 색상 강조 |
| **핵심 비주얼 키워드** | 티어 카드, 전적검색 UI, 승률, MMR 상승, 빠른 컷 |
| **자막(메인)** | "이제 실력 맞는 사람끼리" |

---

## 2. 마이크로 컷 분할 (총 4초)

| 구간 | 시점 | 내용 | 길이 |
|---|---|---|---|
| 5-A | 8.0~8.5s | "이제 실력 맞는 사람끼리" 자막 등장 + 4개 티어 카드 그리드 페이드 인 | 0.5s |
| 5-B | 8.5~9.5s | 4개 티어 카드 빠르게 순회 (볼링 브론즈 → 당구 실버 → 배드민턴 골드 → 테니스 플래티넘) | 1.0s |
| 5-C | 9.5~11.0s | 전적검색 UI 등장 (닉네임, 승률 61%, 최근 5연승, MMR 상승 애니메이션) | 1.5s |
| 5-D | 11.0~12.0s | 카메라가 UI에서 빠지면서 화면 전환 준비 | 1.0s |

---

## 3. Runway 프롬프트 (배경용 — 단 1개만 생성)

> CUT 5의 UI는 전부 AE에서 만듭니다. Runway는 **배경 1개**만 생성하면 됩니다.

```
Abstract cinematic loop: dark navy background (#0A0E27) with slowly
drifting cyan and magenta neon particles, subtle horizontal scan lines
moving down the frame like a holographic display, soft volumetric glow,
gentle bokeh, deep parallax depth. Futuristic e-sports interface
atmosphere, calm but powerful, 5 seconds duration. No text, no characters,
no UI elements, no logo.
```

> 이 배경 위에 모든 UI를 합성합니다.

---

## 4. 모션그래픽 설계 (메인 작업)

### 4-1. 티어 카드 디자인 (5-B 핵심)

각 카드 1초씩 화면 채우거나, 1초 안에 4장을 빠르게 슬라이드.

**카드 공통 레이아웃**:
```
┌──────────────────────────┐
│  [스포츠 아이콘]          │
│                          │
│   BOWLING                │ ← 영문 스포츠명
│   ───────                │
│   ⬢ BRONZE              │ ← 티어 + 엠블럼
│                          │
│  @nickname123            │ ← 닉네임
└──────────────────────────┘
```

**티어별 색상**:
| 티어 | 메인 색상 | 글로우 | 엠블럼 모양 |
|---|---|---|---|
| BRONZE | #B97A56 (브론즈 갈색) | 약하게 | 삼각 ▽ |
| SILVER | #C0C0C0 (실버 그레이) | 중간 | 다이아 ◇ |
| GOLD | #FFC107 (골드 옐로우) | 강하게 | 오각 ⬟ |
| PLATINUM | #00BFA6 (시안 그린) | 매우 강하게 | 육각 ⬢ |

> 디자인 팁: **롤 티어 엠블럼 그대로 복사 금지** — 자체 디자인으로.

### 4-2. 티어 카드 모션 (5-B, 1초 안에 4장)

```
8.50s: BRONZE 카드 슬라이드 인 (좌→우) + 0.05초 화이트 플래시
8.65s: SILVER 카드 슬라이드 인 (이전 카드 밀어내며)
8.80s: GOLD 카드 슬라이드 인
8.95s: PLATINUM 카드 슬라이드 인 + 살짝 강한 글로우 (가장 높은 티어 강조)
9.50s: 4장이 다시 그리드로 정렬 (2x2)
```

### 4-3. 전적검색 UI 디자인 (5-C 핵심)

**레이아웃**:
```
┌─────────────────────────────────┐
│ @player_kim  ⬢ PLATINUM IV      │ ← 상단: 닉네임 + 현재 티어
├─────────────────────────────────┤
│ 승률      ████████░░  61%       │ ← 프로그레스 바
│ 최근 5경기  ✓ ✓ ✓ ✓ ✓             │ ← 연승 마크
│ MMR       1847 ▲+24              │ ← 상승 화살표
└─────────────────────────────────┘
```

### 4-4. 전적 UI 모션 (5-C, 1.5초)

```
9.50s: UI 프레임 페이드 인 + 위에서 슬라이드 다운
9.70s: 닉네임 타이핑 효과 (한 글자씩 0.05s 간격)
9.90s: 승률 바 0% → 61% 채워짐 (0.4초 이즈인아웃)
10.30s: 5연승 마크 하나씩 ✓ ✓ ✓ ✓ ✓ (각 0.05s 간격, "탁탁탁" 효과음)
10.55s: MMR 숫자 카운트업 (1000 → 1847, 0.3초)
10.85s: "▲+24" 녹색 화살표 강조 등장 + 살짝 펄스
11.00s: 전체 UI 마이크로 펄스 1회 (강조)
```

### 4-5. 자막 텍스트

**"이제 실력 맞는 사람끼리"** (5-A, 0.5초 등장 → 끝까지 유지)
```
Font: Pretendard ExtraBold
Size: 화면 너비의 75%
Color: #FFFFFF
Stroke: #00E5FF (시안), 6px
Glow: Outer Glow Cyan 60%
Position: 화면 상단 1/4 지점
Animation: Glitch In 0.1s → Hold 3.5s → Fade Out 0.1s (CUT 6 진입 전)
```

---

## 5. Negative Prompt (Runway 배경용)

```
no text, no UI, no buttons, no charts, no graphs, no people,
no faces, no logo, no watermark, no characters,
no realistic objects, no specific brand,
no League of Legends logo, no Valorant logo
```

---

## 6. 참고 레퍼런스

- **레퍼런스 UI**: OP.GG 전적검색 페이지, 발로란트 트래커 페이지, FACEIT 프로필
- **레퍼런스 모션**: 롤 시즌 종료 "Year in Review" 영상, 발로란트 에피소드 트레일러
- **티어 엠블럼 디자인**: 직접 디자인 (Figma에서 폴리곤 + 글로우 조합) — **기존 게임 엠블럼 복사 금지**

### 6-1. Figma 디자인 시작 템플릿

```
Frame: 1080 x 1920 (Reels 세로)
Background: #0A0E27 (Runway 배경 영상 위에 올라감)
Card Size: 600 x 400 px (그리드 배치 시 2x2)
Card Background: Linear Gradient (티어 색상 30% → 검정 80%)
Card Border: 2px solid (티어 색상), Glow Outer
Text Stack:
  - Sport Name: Inter Bold 48px, White
  - Tier Name: Inter ExtraBold 72px, 티어 색상
  - Nickname: Pretendard Medium 36px, #AAAAAA
```

---

## 7. 시도 횟수 가이드

| 항목 | 횟수 |
|---|---|
| Runway 배경 영상 | 2~3회 |
| **CUT 5 Runway 총** | **2~3회** |
| AE 모션 작업 | 3~5시간 (가장 무거운 컷) |

---

## 8. 후처리 (전체 통합)

| 단계 | 작업 | 도구 |
|---|---|---|
| 1 | Runway 배경 영상 5초짜리 1개 채택 | Premiere |
| 2 | Figma에서 티어 카드 4종 + 전적 UI 디자인 | Figma |
| 3 | AE에 PNG 시퀀스 또는 SVG 임포트 | After Effects |
| 4 | 5-A → 5-B → 5-C → 5-D 모션 합성 | AE |
| 5 | 효과음 레이어:<br>- 8.5s: 카드 슬라이드 "스와이프" × 4<br>- 9.5s: UI 등장 "위웅"<br>- 10.3s: 연승 마크 "탁탁탁탁탁"<br>- 10.5s: 카운트업 디지털 사운드<br>- 10.85s: MMR 상승 "팅!" | Epidemic Sound |
| 6 | BGM **메인 드랍** (8.0s 직후) | 편집 툴 |
| 7 | 11.95s 직전 살짝 화이트 플래시 → CUT 6 진입 | AE / Lumetri |

---

## 9. 비용 예상

| 항목 | 비용 |
|---|---|
| Runway (2~3회) | ~$0.75 |
| Figma 디자인 | 1~2시간 |
| AE 모션 | 3~5시간 |
| 효과음 라이브러리 | 구독 가정 $0 |
| **CUT 5 총 예상** | **~$0.75 + 4~7h 작업** |

> **시간은 가장 많이 걸리지만 Runway 비용은 가장 적은 컷.**

---

## 10. 체크리스트

- [ ] 4개 티어 카드가 **1초 안에 빠르게** 지나가는가? (느리면 지루)
- [ ] PLATINUM이 **가장 강한 글로우**로 강조되는가?
- [ ] 전적 UI 등장이 **롤 OP.GG 보는 느낌**을 주는가?
- [ ] 승률 바 / MMR 카운트업이 **부드럽게** 애니메이션되는가?
- [ ] 5연승 ✓ 마크가 **연속 효과음**과 정확히 싱크되는가?
- [ ] "이제 실력 맞는 사람끼리" 자막이 **4초 내내 잘 보이는가**?
- [ ] CUT 4의 시안+마젠타 톤이 **유지**되는가?
- [ ] (저작권) **실제 게임 UI / 엠블럼 그대로 복사 안 했는가**?

---

## 11. 다음 작업

- [ ] CUT 5 채택 후 → CUT 6 (지역 매칭 / 지도) 진행
- [ ] 티어 카드 디자인 에셋은 **CUT 6, CUT 7에서도 재사용** (지도 핀에 들어감)
- [ ] BGM 드랍 후 CUT 6까지 텐션 유지

---

**작성일**: 2026-05-24
**관련 컷**: [CUT 1](./reels-ad-cut1-runway-prompt.md) · [CUT 2](./reels-ad-cut2-runway-prompt.md) · [CUT 3](./reels-ad-cut3-runway-prompt.md) · [CUT 4](./reels-ad-cut4-runway-prompt.md) · CUT 6 (작성 예정)
