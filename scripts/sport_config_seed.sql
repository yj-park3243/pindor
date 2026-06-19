-- 종목 칩 순서/표시명/노출을 DB로 제어 (app_versions.sport_config). 배열 순서 = 종목 표시 순서.
-- 순서를 바꾸려면 아래 배열 순서만 바꾸면 됨. 숨기려면 visible:false.
UPDATE app_versions SET sport_config = '[
  {"value":"GOLF","label":"골프","visible":true},
  {"value":"BILLIARDS_4BALL","label":"당구 4구","visible":true},
  {"value":"BILLIARDS_3CUSHION","label":"당구 3쿠션","visible":true},
  {"value":"TENNIS","label":"테니스","visible":true},
  {"value":"TABLE_TENNIS","label":"탁구","visible":true},
  {"value":"BADMINTON","label":"배드민턴","visible":true},
  {"value":"BOWLING","label":"볼링","visible":true},
  {"value":"ROCK_PAPER_SCISSORS","label":"가위바위보","visible":true},
  {"value":"ARM_WRESTLING","label":"팔씨름","visible":true}
]'::jsonb;

SELECT platform, jsonb_array_length(sport_config) AS 종목수,
       (SELECT string_agg(e->>'label', ' › ' ORDER BY ord) FROM jsonb_array_elements(sport_config) WITH ORDINALITY t(e, ord)) AS 순서
FROM app_versions;
