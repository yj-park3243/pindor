import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_time_picker_spinner/flutter_time_picker_spinner.dart';
import '../../config/theme.dart';
import '../../core/auth/verification_gate.dart';
import '../../models/notification.dart';
import '../../repositories/notification_repository.dart';
import '../../widgets/common/app_toast.dart';
import '../../core/utils/notification_gate.dart';

const _accent = Color(0xFF7C4DFF);
const _days = [
  ['mon', '월'], ['tue', '화'], ['wed', '수'], ['thu', '목'],
  ['fri', '금'], ['sat', '토'], ['sun', '일'],
];

/// 매칭 제안 설정 — 상단 켜기/끄기 토글 + 요일별 시간대.
/// 저장 버튼 없음: 변경 즉시 서버에 반영.
class AutoMatchScheduleScreen extends ConsumerStatefulWidget {
  const AutoMatchScheduleScreen({super.key});
  @override
  ConsumerState<AutoMatchScheduleScreen> createState() => _AutoMatchScheduleScreenState();
}

class _AutoMatchScheduleScreenState extends ConsumerState<AutoMatchScheduleScreen> {
  bool _loading = true;
  bool _enabled = false;
  bool _always = true;
  final Map<String, bool> _on = {for (final d in _days) d[0]: false};
  final Map<String, TimeOfDay> _start = {
    for (final d in _days) d[0]: const TimeOfDay(hour: 19, minute: 0)
  };
  final Map<String, TimeOfDay> _end = {
    for (final d in _days) d[0]: const TimeOfDay(hour: 22, minute: 0)
  };
  int _dailyLimit = 3; // 0 = 무제한
  NotificationSettings? _base;

  @override
  void initState() {
    super.initState();
    _load();
  }

  TimeOfDay _parse(String hhmm) {
    final p = hhmm.split(':');
    return TimeOfDay(
      hour: int.tryParse(p[0]) ?? 0,
      minute: int.tryParse(p.length > 1 ? p[1] : '0') ?? 0,
    );
  }

  String _fmt(TimeOfDay t) =>
      '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';

  Future<void> _load() async {
    try {
      final s = await ref.read(notificationRepositoryProvider).getSettings();
      _base = s;
      _enabled = s.autoMatchEnabled;
      _dailyLimit = s.autoMatchDailyLimit;
      final sch = s.autoMatchSchedule;
      if (sch != null) {
        _always = false;
        sch.forEach((day, ranges) {
          if (_on.containsKey(day) &&
              ranges is List &&
              ranges.isNotEmpty &&
              ranges[0] is List &&
              (ranges[0] as List).length == 2) {
            _on[day] = true;
            _start[day] = _parse(ranges[0][0] as String);
            _end[day] = _parse(ranges[0][1] as String);
          }
        });
      }
    } catch (_) {}
    if (mounted) setState(() => _loading = false);
  }

  /// _always면 null(항상), 아니면 선택 요일 map(빈 map 가능)
  Map<String, dynamic>? _buildSchedule() {
    if (_always) return null;
    final m = <String, dynamic>{};
    for (final d in _days) {
      if (_on[d[0]] == true) {
        m[d[0]] = [
          [_fmt(_start[d[0]]!), _fmt(_end[d[0]]!)]
        ];
      }
    }
    return m;
  }

  /// 변경 즉시 저장.
  Future<void> _persist() async {
    if (_base == null) return;
    final schedule = _buildSchedule();
    final next = _base!.copyWith(
      autoMatchEnabled: _enabled,
      autoMatchSchedule: schedule,
      autoMatchDailyLimit: _dailyLimit,
      clearSchedule: schedule == null,
    );
    final prev = _base;
    _base = next;
    try {
      await ref.read(notificationRepositoryProvider).updateSettings(next);
    } catch (e) {
      _base = prev; // 저장 실패 → 메모리 상태 롤백
      if (mounted) {
        if (await NotificationGate.handleNoDeviceToken(context, e)) {
          // 토큰 없어 자동매칭 켜기 실패 → 토글 원위치
          setState(() => _enabled = prev?.autoMatchEnabled ?? false);
          return;
        }
        AppToast.error('저장에 실패했어요. 다시 시도해 주세요.');
      }
    }
  }

  Future<void> _toggleEnabled(bool v) async {
    if (v) {
      // 켤 때만 본인인증 필요 — 미인증이면 게이트 후 중단(토글 원위치)
      final ok = await ensurePhoneVerified(context, ref);
      if (!ok) return;
    }
    setState(() => _enabled = v);
    _persist();
  }

  Future<void> _pick(String day, bool isStart) async {
    final init = isStart ? _start[day]! : _end[day]!;
    var temp = TimeOfDay(hour: init.hour, minute: init.minute);
    final result = await showModalBottomSheet<TimeOfDay>(
      context: context,
      backgroundColor: const Color(0xFF1A1A1A),
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
      ),
      builder: (ctx) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 16, 20, 20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(isStart ? '시작 시간' : '종료 시간',
                  style: const TextStyle(
                      color: AppTheme.textPrimary, fontSize: 16, fontWeight: FontWeight.w700)),
              const SizedBox(height: 8),
              TimePickerSpinner(
                time: DateTime(2000, 1, 1, init.hour, init.minute),
                is24HourMode: true,
                isShowSeconds: false,
                minutesInterval: 10,
                isForce2Digits: true,
                itemHeight: 44,
                spacing: 40,
                normalTextStyle: const TextStyle(fontSize: 20, color: AppTheme.textSecondary),
                highlightedTextStyle:
                    const TextStyle(fontSize: 26, color: _accent, fontWeight: FontWeight.w700),
                onTimeChange: (t) => temp = TimeOfDay(hour: t.hour, minute: t.minute),
              ),
              const SizedBox(height: 12),
              SizedBox(
                width: double.infinity,
                child: ElevatedButton(
                  style: ElevatedButton.styleFrom(
                    backgroundColor: _accent,
                    padding: const EdgeInsets.symmetric(vertical: 14),
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                  ),
                  onPressed: () => Navigator.pop(ctx, temp),
                  child: const Text('확인',
                      style: TextStyle(color: Colors.white, fontWeight: FontWeight.w700)),
                ),
              ),
            ],
          ),
        ),
      ),
    );
    if (result != null) {
      setState(() {
        if (isStart) {
          _start[day] = result;
        } else {
          _end[day] = result;
        }
      });
      _persist();
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: const Color(0xFF0A0A0A),
      appBar: AppBar(
        backgroundColor: const Color(0xFF0A0A0A),
        elevation: 0,
        title: const Text('매칭 제안 설정',
            style: TextStyle(color: AppTheme.textPrimary, fontSize: 17, fontWeight: FontWeight.w700)),
        iconTheme: const IconThemeData(color: AppTheme.textPrimary),
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator(color: _accent))
          : ListView(
              padding: const EdgeInsets.all(16),
              children: [
                // 상단 켜기/끄기 토글
                Container(
                  decoration: BoxDecoration(
                    color: const Color(0xFF141414),
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(color: const Color(0xFF2A2A2A)),
                  ),
                  child: SwitchListTile(
                    value: _enabled,
                    onChanged: _toggleEnabled,
                    activeColor: _accent,
                    title: const Text('매칭 제안 받기',
                        style: TextStyle(color: AppTheme.textPrimary, fontWeight: FontWeight.w700)),
                    subtitle: const Text('같은 핀·종목으로 누가 매칭을 신청하면 수락 여부를 물어봐요',
                        style: TextStyle(color: AppTheme.textSecondary, fontSize: 12)),
                  ),
                ),
                const SizedBox(height: 16),
                // 켜진 경우에만 시간대 설정 활성화
                Opacity(
                  opacity: _enabled ? 1.0 : 0.4,
                  child: IgnorePointer(
                    ignoring: !_enabled,
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Padding(
                          padding: EdgeInsets.only(top: 4, bottom: 8),
                          child: Text('하루 받을 제안 수',
                              style: TextStyle(
                                  color: AppTheme.textSecondary, fontSize: 13, fontWeight: FontWeight.w700)),
                        ),
                        Wrap(
                          spacing: 8,
                          children: const [
                            [3, '3회'],
                            [5, '5회'],
                            [10, '10회'],
                            [0, '무제한'],
                          ].map((o) => _limitChip(o[0] as int, o[1] as String)).toList(),
                        ),
                        const Divider(color: Color(0xFF1F1F1F), height: 24),
                        CheckboxListTile(
                          value: _always,
                          onChanged: (v) {
                            setState(() => _always = v ?? false);
                            _persist();
                          },
                          activeColor: _accent,
                          contentPadding: EdgeInsets.zero,
                          controlAffinity: ListTileControlAffinity.leading,
                          title: const Text('항상 받기',
                              style: TextStyle(color: AppTheme.textPrimary, fontWeight: FontWeight.w600)),
                          subtitle: const Text('체크하면 시간 제한 없이 항상 제안을 받아요',
                              style: TextStyle(color: AppTheme.textSecondary, fontSize: 12)),
                        ),
                        const Divider(color: Color(0xFF1F1F1F), height: 24),
                        const Padding(
                          padding: EdgeInsets.only(bottom: 8),
                          child: Text('요일별 시간대',
                              style: TextStyle(
                                  color: AppTheme.textSecondary, fontSize: 13, fontWeight: FontWeight.w700)),
                        ),
                        // "항상 받기" 체크 시 요일/시간 비활성화
                        Opacity(
                          opacity: _always ? 0.4 : 1.0,
                          child: IgnorePointer(
                            ignoring: _always,
                            child: Column(children: _days.map((d) => _dayRow(d[0], d[1])).toList()),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ],
            ),
    );
  }

  Widget _dayRow(String key, String label) {
    final on = _on[key] == true;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        children: [
          SizedBox(
            width: 80,
            child: Row(
              children: [
                Checkbox(
                  value: on,
                  onChanged: (v) {
                    setState(() => _on[key] = v ?? false);
                    _persist();
                  },
                  activeColor: _accent,
                  materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                  visualDensity: VisualDensity.compact,
                ),
                Text(label,
                    style: TextStyle(
                        color: on ? AppTheme.textPrimary : AppTheme.textSecondary,
                        fontWeight: FontWeight.w600)),
              ],
            ),
          ),
          Expanded(
            child: Row(
              children: [
                Expanded(child: _timeBtn(on ? _fmt(_start[key]!) : '--:--', on ? () => _pick(key, true) : null)),
                const Padding(
                    padding: EdgeInsets.symmetric(horizontal: 8),
                    child: Text('~', style: TextStyle(color: AppTheme.textSecondary))),
                Expanded(child: _timeBtn(on ? _fmt(_end[key]!) : '--:--', on ? () => _pick(key, false) : null)),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _limitChip(int value, String label) {
    final selected = _dailyLimit == value;
    return ChoiceChip(
      label: Text(label),
      selected: selected,
      onSelected: (_) {
        setState(() => _dailyLimit = value);
        _persist();
      },
      selectedColor: _accent,
      backgroundColor: const Color(0xFF1A1A1A),
      labelStyle: TextStyle(
        color: selected ? Colors.white : AppTheme.textSecondary,
        fontWeight: FontWeight.w600,
      ),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(8),
        side: BorderSide(color: selected ? _accent : const Color(0xFF2A2A2A)),
      ),
    );
  }

  Widget _timeBtn(String text, VoidCallback? onTap) {
    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 10),
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: const Color(0xFF1A1A1A),
          borderRadius: BorderRadius.circular(8),
          border: Border.all(color: const Color(0xFF2A2A2A)),
        ),
        child: Text(text,
            style: TextStyle(
                color: onTap != null ? AppTheme.textPrimary : AppTheme.textDisabled,
                fontSize: 14,
                fontWeight: FontWeight.w600)),
      ),
    );
  }
}
