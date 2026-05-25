/// 종목별 인원 규칙 — 서버 sport-rules.ts 와 동일 매트릭스
///
/// 클라이언트 검증용: POST /open-rooms 호출 전 maxMembers 검증에 사용한다.
library;

/// 인원 규칙 타입
sealed class MemberRule {
  const MemberRule();

  bool isValid(int members) {
    return switch (this) {
      MemberRuleRange r => members >= r.min && members <= r.max,
      MemberRuleEnum e => e.allowed.contains(members),
    };
  }

  int get defaultValue {
    return switch (this) {
      MemberRuleRange r => r.min,
      MemberRuleEnum e => e.allowed.first,
    };
  }
}

class MemberRuleRange extends MemberRule {
  final int min;
  final int max;
  const MemberRuleRange({required this.min, required this.max});
}

class MemberRuleEnum extends MemberRule {
  final List<int> allowed;
  const MemberRuleEnum({required this.allowed});
}

/// 번개 지원 종목 + 인원 규칙 (RPS·팔씨름 제외)
const Map<String, MemberRule> kSportRoomMemberRules = {
  'GOLF':                 MemberRuleRange(min: 2, max: 4),
  'BILLIARDS':            MemberRuleRange(min: 2, max: 4),
  'BILLIARDS_4BALL':      MemberRuleRange(min: 2, max: 4),
  'BILLIARDS_3CUSHION':   MemberRuleRange(min: 2, max: 4),
  'TENNIS':               MemberRuleEnum(allowed: [2, 4]),
  'BADMINTON':            MemberRuleEnum(allowed: [2, 4]),
  'TABLE_TENNIS':         MemberRuleEnum(allowed: [2, 4]),
  'BOWLING':              MemberRuleRange(min: 2, max: 8),
  'SOCCER':               MemberRuleRange(min: 4, max: 22),
  'BASKETBALL':           MemberRuleRange(min: 2, max: 10),
  'BASEBALL':             MemberRuleRange(min: 4, max: 18),
  'POLICE_AND_THIEF':     MemberRuleRange(min: 4, max: 40),
};

/// 내기가 강제로 비활성화되는 종목 (재미/예능)
const Set<String> kNoBettingSports = {'POLICE_AND_THIEF'};

/// 번개 생성 허용 종목 화이트리스트
/// (팀 스포츠 SOCCER/BASKETBALL/BASEBALL 은 제외 — 번개 컨셉과 맞지 않음.
///  서버 sport-rules.ts·DB 기존 데이터에는 남아 있으므로 과거 생성된 번개는 정상 표시됨)
const List<String> kOpenRoomSports = [
  'GOLF',
  'BILLIARDS',
  'BILLIARDS_4BALL',
  'BILLIARDS_3CUSHION',
  'TENNIS',
  'BADMINTON',
  'TABLE_TENNIS',
  'BOWLING',
  'POLICE_AND_THIEF',
];

/// 종목 한국어 표시명
const Map<String, String> kSportDisplayNames = {
  'GOLF': '골프',
  'BILLIARDS': '당구',
  'BILLIARDS_4BALL': '당구 4구',
  'BILLIARDS_3CUSHION': '당구 3쿠션',
  'TENNIS': '테니스',
  'BADMINTON': '배드민턴',
  'TABLE_TENNIS': '탁구',
  'BOWLING': '볼링',
  'SOCCER': '축구',
  'BASKETBALL': '농구',
  'BASEBALL': '야구',
  'ROCK_PAPER_SCISSORS': '가위바위보',
  'ARM_WRESTLING': '팔씨름',
  'POLICE_AND_THIEF': '경찰과 도둑',
};

String sportDisplayName(String sport) =>
    kSportDisplayNames[sport] ?? sport;
