import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_time_picker_spinner/flutter_time_picker_spinner.dart';
import '../../config/sports.dart';
import '../../config/theme.dart';
import '../../core/auth/verification_gate.dart';
import '../../models/notification.dart';
import '../../models/pin.dart';
import '../../providers/auto_match_targets_provider.dart';
import '../../providers/pin_provider.dart';
import '../../repositories/notification_repository.dart';
import '../../screens/ranking/map_screen.dart';
import '../../widgets/common/app_toast.dart';
import '../../core/utils/notification_gate.dart';

const _accent = Color(0xFF7C4DFF);
const _days = [
  ['mon', '월'], ['tue', '화'], ['wed', '수'], ['thu', '목'],
  ['fri', '금'], ['sat', '토'], ['sun', '일'],
];

/// 매칭 제안 설정 통합 화면
/// - 마스터 on/off 토글 (auto_match_enabled)
/// - 종목 복수 선택 (최대 3개)
/// - 핀 복수 선택 (최대 3개, 지도 선택)
/// - 하루 받을 제안 수 (3/5/10/무제한)
/// - 항상 받기 / 요일별 시간대
class AutoMatchSettingsScreen extends ConsumerStatefulWidget {
  const AutoMatchSettingsScreen({super.key});

  @override
  ConsumerState<AutoMatchSettingsScreen> createState() =>
      _AutoMatchSettingsScreenState();
}

class _AutoMatchSettingsScreenState
    extends ConsumerState<AutoMatchSettingsScreen> {
  // 마스터 토글 + 스케줄
  bool _masterEnabled = false;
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

  // 종목·핀
  List<String> _selectedSports = [];
  List<String> _selectedPinIds = [];

  bool _loadingMaster = true;
  bool _saving = false;
  bool _initedFromServer = false;

  static const _maxSports = 3;
  static const _maxPins = 3;

  @override
  void initState() {
    super.initState();
    _loadSettings();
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

  Future<void> _loadSettings() async {
    try {
      final s = await ref.read(notificationRepositoryProvider).getSettings();
      _base = s;
      _masterEnabled = s.autoMatchEnabled;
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
    if (mounted) setState(() => _loadingMaster = false);
  }

  /// _always면 null(항상), 아니면 선택 요일 map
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

  /// 변경 즉시 서버에 반영 (스케줄·dailyLimit·마스터 토글)
  Future<void> _persist() async {
    if (_base == null) return;
    final schedule = _buildSchedule();
    final next = _base!.copyWith(
      autoMatchEnabled: _masterEnabled,
      autoMatchSchedule: schedule,
      autoMatchDailyLimit: _dailyLimit,
      clearSchedule: schedule == null,
    );
    final prev = _base;
    _base = next;
    try {
      await ref.read(notificationRepositoryProvider).updateSettings(next);
    } catch (e) {
      _base = prev;
      if (mounted) {
        if (await NotificationGate.handleNoDeviceToken(context, e)) {
          setState(() => _masterEnabled = prev?.autoMatchEnabled ?? false);
          return;
        }
        AppToast.error('저장에 실패했어요. 다시 시도해 주세요.');
      }
    }
  }

  Future<void> _toggleMaster(bool v) async {
    if (v) {
      final ok = await ensurePhoneVerified(context, ref);
      if (!ok) return;
    }
    setState(() => _masterEnabled = v);
    _persist();
  }

  void _toggleSport(String sport) {
    if (_selectedSports.contains(sport)) {
      setState(() => _selectedSports = List.from(_selectedSports)..remove(sport));
    } else {
      if (_selectedSports.length >= _maxSports) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('종목은 최대 3개까지 선택할 수 있습니다.'),
            duration: Duration(seconds: 2),
          ),
        );
        return;
      }
      setState(() => _selectedSports = List.from(_selectedSports)..add(sport));
    }
  }

  Future<void> _openMapSelection() async {
    final result = await Navigator.of(context).push<List<String>>(
      MaterialPageRoute(
        builder: (_) => MapScreen(
          selectionMode: true,
          initialSelectedPinIds: List.from(_selectedPinIds),
        ),
        fullscreenDialog: true,
      ),
    );
    if (result != null && mounted) {
      setState(() => _selectedPinIds = result);
    }
  }

  /// 핀·종목 구독 저장 (저장 버튼 탭 시)
  Future<void> _saveTargets() async {
    if (_selectedSports.isEmpty && _selectedPinIds.isNotEmpty) {
      AppToast.error('종목을 1개 이상 선택해 주세요.');
      return;
    }
    if (_selectedPinIds.isEmpty && _selectedSports.isNotEmpty) {
      AppToast.error('핀을 1개 이상 선택해 주세요.');
      return;
    }
    // 둘 다 비어있으면 = 자동매칭 구독 전체 해제 → 실수 방지 확인
    if (_selectedSports.isEmpty && _selectedPinIds.isEmpty) {
      final ok = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('자동매칭 구독 해제'),
          content: const Text('선택한 종목·핀이 없어 자동매칭 구독이 모두 해제됩니다. 계속할까요?'),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('취소')),
            TextButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('해제')),
          ],
        ),
      );
      if (ok != true) return;
    }
    setState(() => _saving = true);
    try {
      await ref.read(autoMatchTargetsProvider.notifier).saveTargets(
            _selectedPinIds,
            _selectedSports,
          );
      if (mounted) {
        AppToast.success('자동매칭 구독이 저장되었습니다.');
        Navigator.of(context).pop(); // 저장 후 이전 화면으로
      }
    } catch (e) {
      if (mounted) AppToast.error('저장에 실패했어요. 다시 시도해 주세요.');
    } finally {
      if (mounted) setState(() => _saving = false);
    }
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
    final targetsAsync = ref.watch(autoMatchTargetsProvider);
    final allPins = ref.watch(allPinsProvider).valueOrNull ?? [];

    // 최초 1회만 서버값으로 핀·종목 초기화
    targetsAsync.whenData((targets) {
      if (!_initedFromServer) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted && !_initedFromServer) {
            setState(() {
              _initedFromServer = true;
              _selectedSports = List.from(targets.sports);
              _selectedPinIds = List.from(targets.pins);
            });
          }
        });
      }
    });

    return Scaffold(
      backgroundColor: const Color(0xFF0A0A0A),
      appBar: AppBar(
        backgroundColor: const Color(0xFF0A0A0A),
        elevation: 0,
        title: const Text(
          '매칭 제안 설정',
          style: TextStyle(
            color: AppTheme.textPrimary,
            fontSize: 17,
            fontWeight: FontWeight.w700,
          ),
        ),
        iconTheme: const IconThemeData(color: AppTheme.textPrimary),
        actions: [
          TextButton(
            onPressed: _saving ? null : _saveTargets,
            child: _saving
                ? const SizedBox(
                    width: 16,
                    height: 16,
                    child: CircularProgressIndicator(strokeWidth: 2, color: _accent),
                  )
                : const Text(
                    '저장',
                    style: TextStyle(
                      color: _accent,
                      fontWeight: FontWeight.w700,
                      fontSize: 15,
                    ),
                  ),
          ),
        ],
      ),
      body: _loadingMaster
          ? const Center(child: CircularProgressIndicator(color: _accent))
          : ListView(
              padding: const EdgeInsets.all(16),
              children: [
                // ─── 마스터 토글 ───
                Container(
                  decoration: BoxDecoration(
                    color: const Color(0xFF141414),
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(color: const Color(0xFF2A2A2A)),
                  ),
                  child: SwitchListTile(
                    value: _masterEnabled,
                    onChanged: _toggleMaster,
                    activeColor: _accent,
                    title: const Text(
                      '매칭 제안 받기',
                      style: TextStyle(
                        color: AppTheme.textPrimary,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    subtitle: const Text(
                      '켜져 있고 구독이 1개 이상이어야 자동매칭이 동작합니다',
                      style: TextStyle(color: AppTheme.textSecondary, fontSize: 12),
                    ),
                  ),
                ),
                const SizedBox(height: 24),

                // ─── 종목 복수 선택 ───
                _SectionHeader(
                  title: '종목 선택',
                  subtitle: '최대 ${_maxSports}개 · ${_selectedSports.length}개 선택됨',
                ),
                const SizedBox(height: 10),
                Opacity(
                  opacity: _masterEnabled ? 1.0 : 0.45,
                  child: IgnorePointer(
                    ignoring: !_masterEnabled,
                    child: _SportChipSelector(
                      selected: _selectedSports,
                      onToggle: _toggleSport,
                    ),
                  ),
                ),
                const SizedBox(height: 24),

                // ─── 핀 복수 선택 ───
                _SectionHeader(
                  title: '핀 선택',
                  subtitle: '최대 ${_maxPins}개 · ${_selectedPinIds.length}개 선택됨',
                ),
                const SizedBox(height: 10),
                Opacity(
                  opacity: _masterEnabled ? 1.0 : 0.45,
                  child: IgnorePointer(
                    ignoring: !_masterEnabled,
                    child: _PinSelector(
                      selectedPinIds: _selectedPinIds,
                      allPins: allPins,
                      onOpenMap: _openMapSelection,
                      onRemove: (id) =>
                          setState(() => _selectedPinIds.remove(id)),
                    ),
                  ),
                ),
                const SizedBox(height: 24),

                // ─── 하루 받을 제안 수 / 항상받기 / 요일별 시간대 ───
                Opacity(
                  opacity: _masterEnabled ? 1.0 : 0.4,
                  child: IgnorePointer(
                    ignoring: !_masterEnabled,
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Padding(
                          padding: EdgeInsets.only(bottom: 8),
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
                const SizedBox(height: 24),

                // ─── 구독 동작 방식 안내 ───
                Container(
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(
                    color: const Color(0xFF141414),
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(color: const Color(0xFF2A2A2A)),
                  ),
                  child: const Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        '구독 동작 방식',
                        style: TextStyle(
                          color: AppTheme.textPrimary,
                          fontWeight: FontWeight.w700,
                          fontSize: 13,
                        ),
                      ),
                      SizedBox(height: 8),
                      _InfoRow(
                        icon: Icons.check_circle_outline,
                        text: '선택한 핀×종목 조합(최대 9개)에서 자동으로 매칭 상대를 찾습니다',
                      ),
                      SizedBox(height: 6),
                      _InfoRow(
                        icon: Icons.merge_type_rounded,
                        text: '여러 제안을 동시에 받을 수 있으며, 하나 수락 시 나머지는 자동 취소됩니다',
                      ),
                      SizedBox(height: 6),
                      _InfoRow(
                        icon: Icons.pause_circle_outline,
                        text: '진행 중인 매칭이 있으면 모든 구독이 일시 중지됩니다',
                      ),
                    ],
                  ),
                ),

                const SizedBox(height: 40),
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

class _SectionHeader extends StatelessWidget {
  final String title;
  final String subtitle;

  const _SectionHeader({required this.title, required this.subtitle});

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        Text(
          title,
          style: const TextStyle(
            color: AppTheme.textPrimary,
            fontWeight: FontWeight.w700,
            fontSize: 15,
          ),
        ),
        const SizedBox(width: 8),
        Text(
          subtitle,
          style: const TextStyle(color: AppTheme.textSecondary, fontSize: 12),
        ),
      ],
    );
  }
}

class _SportChipSelector extends StatelessWidget {
  final List<String> selected;
  final void Function(String) onToggle;

  const _SportChipSelector({required this.selected, required this.onToggle});

  @override
  Widget build(BuildContext context) {
    final sports = activeSports();
    return Wrap(
      spacing: 8,
      runSpacing: 8,
      children: sports.map((s) {
        final isSelected = selected.contains(s.value);
        return GestureDetector(
          onTap: () => onToggle(s.value),
          child: AnimatedContainer(
            duration: const Duration(milliseconds: 150),
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
            decoration: BoxDecoration(
              color: isSelected ? _accent : const Color(0xFF1A1A1A),
              borderRadius: BorderRadius.circular(20),
              border: Border.all(
                color: isSelected ? _accent : const Color(0xFF333333),
                width: 1.5,
              ),
              boxShadow: isSelected
                  ? [BoxShadow(color: _accent.withValues(alpha: 0.3), blurRadius: 8, offset: const Offset(0, 2))]
                  : [],
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(sportEmoji(s.value), style: const TextStyle(fontSize: 14, height: 1.1)),
                const SizedBox(width: 6),
                Text(
                  s.label,
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w600,
                    color: isSelected ? Colors.white : AppTheme.textSecondary,
                  ),
                ),
                if (isSelected) ...[
                  const SizedBox(width: 4),
                  const Icon(Icons.check, color: Colors.white, size: 14),
                ],
              ],
            ),
          ),
        );
      }).toList(),
    );
  }
}

class _PinSelector extends StatelessWidget {
  final List<String> selectedPinIds;
  final List<Pin> allPins;
  final VoidCallback onOpenMap;
  final void Function(String) onRemove;

  const _PinSelector({
    required this.selectedPinIds,
    required this.allPins,
    required this.onOpenMap,
    required this.onRemove,
  });

  String _pinName(String pinId) {
    try {
      return allPins.firstWhere((p) => p.id == pinId).name;
    } catch (_) {
      return pinId;
    }
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (selectedPinIds.isNotEmpty) ...[
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: selectedPinIds.map((id) {
              final name = _pinName(id);
              return Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                decoration: BoxDecoration(
                  color: const Color(0xFF1A1A2E),
                  borderRadius: BorderRadius.circular(20),
                  border: Border.all(color: _accent, width: 1.5),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Icon(Icons.location_on_rounded, color: _accent, size: 14),
                    const SizedBox(width: 4),
                    Text(
                      name,
                      style: const TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w600,
                        color: Colors.white,
                      ),
                    ),
                    const SizedBox(width: 6),
                    GestureDetector(
                      onTap: () => onRemove(id),
                      child: const Icon(Icons.close, color: AppTheme.textSecondary, size: 14),
                    ),
                  ],
                ),
              );
            }).toList(),
          ),
          const SizedBox(height: 10),
        ],

        GestureDetector(
          onTap: onOpenMap,
          child: Container(
            width: double.infinity,
            padding: const EdgeInsets.symmetric(vertical: 14),
            decoration: BoxDecoration(
              color: const Color(0xFF141414),
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: const Color(0xFF2A2A2A)),
            ),
            child: const Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Icon(Icons.map_rounded, color: _accent, size: 18),
                SizedBox(width: 8),
                Text(
                  '지도에서 핀 선택',
                  style: TextStyle(
                    color: _accent,
                    fontWeight: FontWeight.w700,
                    fontSize: 14,
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

class _InfoRow extends StatelessWidget {
  final IconData icon;
  final String text;

  const _InfoRow({required this.icon, required this.text});

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Icon(icon, color: AppTheme.textSecondary, size: 14),
        const SizedBox(width: 8),
        Expanded(
          child: Text(
            text,
            style: const TextStyle(
              color: AppTheme.textSecondary,
              fontSize: 12,
              height: 1.4,
            ),
          ),
        ),
      ],
    );
  }
}
