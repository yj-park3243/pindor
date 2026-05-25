# Reels 광고 — CUT 3 Runway 프롬프트 문서

> **목적**: 동네 스포츠 매칭 앱 Reels 광고의 세 번째 컷(4~6초, 멘탈 붕괴)을 Runway Gen-3/Gen-4 로 생성하기 위한 프롬프트.
> **러닝타임**: 2초 (Runway 최소 단위 5초로 생성 후 편집에서 컷)
> **사용 모델 권장**: Runway Gen-3 Alpha Turbo (또는 Gen-4)
> **이전 컷**: [CUT 2 — 고인물 등장](./reels-ad-cut2-runway-prompt.md)

---

## 1. 컷 컨셉 요약

| 항목 | 내용 |
|---|---|
| **장면** | 주인공이 억지웃음 짓는 클로즈업 + 다른 스포츠에서도 똑같이 당하는 몽타주 (배드민턴 / 당구 / 골프). |
| **감정 톤** | 억지웃음 → 속마음 좌절 → 우울감 (BGM 톤다운) |
| **카메라** | (1) 주인공 페이스 클로즈업 → (2~4) 3종 스포츠 몽타주 빠른 컷 |
| **조명** | 클로즈업은 어둑한 형광등 그림자, 몽타주는 각 스포츠 장소 특유 조명 |
| **핵심 비주얼 키워드** | 억지 미소, 속마음 자막, 배드민턴 스매시, 당구 큐 설명, 골프 클럽 설명 |
| **자막(후처리)** | "재밌네요ㅎㅎ…" → (속마음) "집 가고 싶다" |

---

## 2. Runway 메인 프롬프트 (영문, 복붙용)

> CUT 3는 **4개 마이크로 컷**의 빠른 몽타주입니다. 각 컷 0.5초 내외로 빠르게 흘러갑니다.

### 3-A. 주인공 억지웃음 클로즈업 (4.0~4.6초, 0.6초)

```
Extreme close-up of a young Korean man in his 20s, casual streetwear,
forcing an awkward fake smile while standing in a dim retro bowling
alley. His eyes are dead and empty, mouth corners pulled up unnaturally,
slight nervous sweat on forehead. Subtle micro-expression of internal
suffering. Slow push-in toward his face, shallow depth of field, warm
yellow background bokeh, teal-orange cinematic grade, 35mm anamorphic
lens, film grain. Second-hand embarrassment, fake-polite Korean office
energy. No on-screen text.
```

### 3-B. 배드민턴 스매시 피격 (4.6~5.1초, 0.5초)

```
Mid-shot of the same young Korean man on an indoor badminton court,
holding a racket with poor stance. A shuttlecock smashes into his
forehead at high speed with comedic impact, his head snaps back, body
flies backward in slight slow motion. Bright fluorescent gym lighting,
green court floor, teal-orange grade preserved, 35mm anamorphic, film
grain. Comedic painful expression, exaggerated reaction. No on-screen text.
```

### 3-C. 당구 큐 설명 듣는 멍한 얼굴 (5.1~5.6초, 0.5초)

```
Over-the-shoulder shot of an older Korean billiards veteran enthusiastically
gesturing and explaining cushion angles on a green pool table with chalk
marks and diagrams. The same young Korean man stands across, eyes glazed
over, completely lost expression, slight head tilt of confusion. Dim
billiards hall lighting with hanging lamp over table, teal-orange grade,
35mm anamorphic, shallow depth of field. Brain-melting boredom mood.
No on-screen text.
```

### 3-D. 골프 클럽 설명 무한 루프 (5.6~6.0초, 0.4초)

```
Wide shot of an older Korean golfer on a driving range mat, holding
multiple golf clubs, passionately explaining each one with detailed
gestures. The same young Korean man stands beside him, staring into
the distance with an empty soul-leaving-body expression, slight slump
in posture. Driving range with green netting background, late afternoon
warm light, teal-orange grade, 35mm anamorphic, film grain. Time-stops
boredom energy. No on-screen text.
```

---

## 3. 카메라 / 스타일 디테일 (Runway "Camera Control" 사용 시)

| 마이크로 컷 | Camera Movement | Intensity | 추가 설정 |
|---|---|---|---|
| 3-A 억지웃음 | **Slow Push In** | 2 | 페이스 클로즈업 강조 |
| 3-B 배드민턴 | **Static + Subject Motion** | 0 | 주인공이 뒤로 날아가는 모션이 핵심 |
| 3-C 당구 | **Slow Pan Right** | 1 | 베테랑 → 주인공으로 시선 이동 |
| 3-D 골프 | **Static Wide** | 0 | 정지된 듯한 답답함 강조 |

> Motion Brush 활용 포인트:
> - 3-B: 셔틀콕만 마스킹 → 라켓 너머에서 주인공 얼굴로 직선 궤적
> - 3-A: 입꼬리 영역 마스킹 → 어색하게 올라가는 미세한 움직임

---

## 4. Negative Prompt (피해야 할 요소)

```
no genuine smile, no laughter, no skilled play, no confident posture,
no bright cheerful atmosphere, no anime, no cartoon,
no text, no watermark, no logo, no distorted hands, no extra fingers,
no female protagonist, no different actor across cuts,
no outdoor sports stadium, no professional gear on protagonist
```

> **중요**: "no different actor across cuts" — 4개 컷의 주인공이 **같은 사람**으로 보여야 합니다.
> Runway는 인물 일관성이 약하므로 **Image-to-Video + 같은 베이스 인물 이미지** 사용 권장.

---

## 5. 참고 레퍼런스 (Image-to-Video 사용 필수)

> CUT 3는 인물 일관성이 핵심이라 Text-to-Video로는 거의 불가능. 반드시 Image-to-Video로 작업하세요.

### 베이스 인물 이미지 1장 먼저 확정
```
Cinematic portrait still: young Korean man in his mid-20s, casual
streetwear (hoodie or simple t-shirt), short black hair, ordinary
relatable face, neutral expression, plain background, soft natural
light, 35mm portrait lens, shallow depth of field, photorealistic.
```

이 인물 이미지를 **저장해두고**, 아래 4개 컷의 베이스 이미지를 만들 때 모두 이 얼굴을 참조합니다.

### 3-A 베이스 이미지 프롬프트
```
Cinematic still: extreme close-up of the same young Korean man, forcing
an awkward fake smile, dead empty eyes, dim retro bowling alley
background bokeh, teal-orange grade, 35mm anamorphic, film grain.
```

### 3-B 베이스 이미지 프롬프트
```
Cinematic still: mid-shot of the same young Korean man on indoor
badminton court, shuttlecock frozen mid-air about to hit his forehead,
shocked expression, bright fluorescent gym lighting, green court,
teal-orange grade, 35mm anamorphic.
```

### 3-C 베이스 이미지 프롬프트
```
Cinematic still: the same young Korean man with glazed-over confused
expression, an older Korean billiards veteran beside him gesturing
animatedly at a green pool table, dim billiards hall hanging lamp,
teal-orange grade, 35mm anamorphic.
```

### 3-D 베이스 이미지 프롬프트
```
Cinematic still: the same young Korean man standing on a driving range
mat with empty soul-left-body expression, an older Korean golfer beside
him holding multiple clubs gesturing, green netting background, warm
late afternoon light, teal-orange grade, 35mm anamorphic.
```

> **꿀팁**: Midjourney의 `--cref` (Character Reference) 또는 Runway의 Reference 기능을 활용하면 인물 일관성이 훨씬 좋아집니다.

---

## 6. 시도 횟수 가이드 & 변형 프롬프트

마이크로 컷 4개 + 인물 일관성 이슈로 **총 시도 20~30회** 예상 (CUT 중 가장 많음).

### 변형 A — 억지웃음 더 코믹하게 (3-A)
프롬프트 끝에 추가:
```
slight eye twitch, single bead of sweat rolling down temple, lip corner
trembling, comedic micro-detail
```

### 변형 B — 배드민턴 피격 더 과장 (3-B)
프롬프트 끝에 추가:
```
exaggerated cartoonish impact, hair flying back, glasses (if any) flying
off, anime-style impact freeze frame
```

### 변형 C — 당구/골프 답답함 더 강조 (3-C, 3-D)
프롬프트 끝에 추가:
```
veteran's mouth moving rapidly with motion blur, time appears to slow
around the young man, sense of trapped suffering
```

---

## 7. 후처리 (Runway 결과물 → 최종 컷)

| 단계 | 작업 | 도구 |
|---|---|---|
| 1 | 3-A / 3-B / 3-C / 3-D 각 5초 결과물에서 0.4~0.6초 베스트 구간만 컷 | Premiere / CapCut |
| 2 | 4개 마이크로 컷 빠르게 이어붙임 (총 2초) | 편집 툴 |
| 3 | 컷 사이 **하드컷 + 짧은 "탁" 효과음** 또는 **휘프(whoosh) 트랜지션** | 편집 툴 |
| 4 | BGM **확 다운** — CUT 2의 보스전 BGM에서 잔잔한 우울 BGM으로 급전환 | Epidemic Sound |
| 5 | 자막 타이밍:<br>- 3-A 위: **"재밌네요ㅎㅎ…"** (작게, 입 옆에 말풍선 느낌도 가능)<br>- 3-A 아래: **(속마음) "집 가고 싶다"** (회색, 작게) | Essential Graphics |
| 6 | 3-B 스매시 순간 **0.05초 줌펀치** 효과 | CapCut Punch Zoom |
| 7 | 3-D 마지막에 살짝 페이드 — CUT 4 검은 화면 진입 준비 | 편집 툴 |

### 자막 스타일 — CUT 3는 2종 분리

**(억지 멘트) "재밌네요ㅎㅎ…"**
```
Font: Pretendard Bold
Size: 화면 너비의 40%
Color: #FFFFFF
Stroke: #000000, 4px
Position: 인물 입 옆 (말풍선 스타일 선택 가능)
Animation: Pop in 0.05s, Hold 0.5s
```

**(속마음) "집 가고 싶다"**
```
Font: Pretendard Regular (이탤릭)
Size: 화면 너비의 35%
Color: #888888 (회색 — 속마음 표현)
Stroke: 없음 또는 매우 얇게
Position: 화면 하단
Animation: Slow fade in 0.2s, Hold 0.6s
```

> 회색 속마음 자막은 **"리얼한 한국인의 마음"** 느낌을 살리는 핵심 요소.

---

## 8. 비용 예상 (Runway Gen-3 Alpha Turbo 기준)

| 항목 | 크레딧 |
|---|---|
| 5초 영상 1회 생성 | 25 크레딧 (~$0.25) |
| 마이크로 컷 4개 × 평균 6~7회 시도 | 25회 |
| **CUT 3 총 예상 비용** | **625 크레딧 (~$6.25)** |

> CUT 3가 가장 비싸고 까다로움. 인물 일관성 때문에 시간도 가장 많이 듭니다.
> 절약 팁: **3-B(배드민턴)만** 강하게 살리고 3-C/3-D는 1초도 안 되게 줄여서 시도 횟수를 줄이는 것도 옵션.

---

## 9. 체크리스트

생성 결과물 채택 전 확인:

- [ ] 3-A: 억지웃음이 **확실히 가짜로 보이는가**? (진짜 웃음 NG)
- [ ] 3-A: 눈이 **죽어있는가**? (눈이 웃으면 NG)
- [ ] 3-B: 셔틀콕이 **확실히 이마/얼굴에 맞는가**? (라켓에 맞으면 NG)
- [ ] 3-B: 주인공 리액션이 **충분히 코믹한가**?
- [ ] 3-C: 당구 베테랑이 **충분히 열정적으로** 보이는가?
- [ ] 3-C: 주인공이 **확실히 멍한 표정**인가?
- [ ] 3-D: "영혼 빠져나간" 느낌이 살아있는가?
- [ ] **4개 컷의 주인공이 같은 사람**으로 보이는가? (가장 중요!)
- [ ] CUT 1, CUT 2와 **색감 톤 일치**하는가?
- [ ] 손가락 개수 정상인가? (4컷 모두 체크)

---

## 10. 다음 작업

- [ ] CUT 3 채택 후 → CUT 4 (해결책 등장 - 게임 UI 전환) 진행
- [ ] CUT 3 → CUT 4 전환 시 **검은 화면 + "띠링" 효과음** 준비
- [ ] 우울 BGM → 게임 승급 BGM **급전환 타이밍** 마스터링
- [ ] 베이스 인물 이미지 **재사용 — CUT 7, CUT 8에서도 같은 주인공 등장**

---

## 11. CUT 1~3 통합 톤 기준 (변경 금지)

이후 모든 컷에서 반드시 유지:

```
- Color Grade: teal-orange cinematic
- Lens: 35mm anamorphic
- Film Grain: subtle
- Depth of Field: shallow
- Lighting Mood: warm yellow accent / dim background
- Camera Style: cinematic, slow, deliberate
- Negative: cartoon, anime, watermark, text overlay
```

CUT 4부터는 게임 UI 느낌이 추가되지만, **실사 부분은 위 기준을 유지**해야 일관성이 깨지지 않습니다.

---

**작성일**: 2026-05-24
**관련 컷**: [CUT 1](./reels-ad-cut1-runway-prompt.md) · [CUT 2](./reels-ad-cut2-runway-prompt.md) · CUT 4 (작성 예정)
