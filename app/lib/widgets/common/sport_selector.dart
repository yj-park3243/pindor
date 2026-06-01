import 'package:flutter/material.dart';
import '../../config/sports.dart';
import '../../config/theme.dart';

/// 스포츠 종목 선택기 — 아코디언 토글 + 4열 그리드.
/// 매칭 요청 페이지·핀 상세 바텀시트·방 만들기에서 공용으로 사용한다.
///
/// [sports]가 주어지면 해당 리스트만 노출한다. 헤더의 아이콘·라벨도
/// 이 리스트에서 조회한다. 생략 시 [allSports]를 사용한다.
class SportSelector extends StatefulWidget {
  final String selected;
  final ValueChanged<String> onSelected;
  final List<SportItem>? sports;

  const SportSelector({
    super.key,
    required this.selected,
    required this.onSelected,
    this.sports,
  });

  @override
  State<SportSelector> createState() => _SportSelectorState();
}

class _SportSelectorState extends State<SportSelector> {
  bool _expanded = false;

  List<SportItem> get _sports => widget.sports ?? allSports;

  SportItem _itemFor(String value) {
    return _sports.firstWhere(
      (s) => s.value == value,
      orElse: () => SportItem(value, sportLabel(value), sportIcon(value)),
    );
  }

  @override
  Widget build(BuildContext context) {
    final selectedItem = _itemFor(widget.selected);
    return Column(
      children: [
        // 현재 선택된 종목 (탭하면 펼침/접기)
        GestureDetector(
          key: const Key('sport_selector_header'),
          onTap: () => setState(() => _expanded = !_expanded),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
            decoration: BoxDecoration(
              color: AppTheme.primaryColor.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(12),
              border:
                  Border.all(color: AppTheme.primaryColor.withValues(alpha: 0.3)),
            ),
            child: Row(
              children: [
                Icon(selectedItem.icon,
                    size: 22, color: AppTheme.primaryColor),
                const SizedBox(width: 10),
                Text(
                  selectedItem.label,
                  style: const TextStyle(
                      fontSize: 15,
                      fontWeight: FontWeight.w700,
                      color: AppTheme.primaryColor),
                ),
                const Spacer(),
                AnimatedRotation(
                  turns: _expanded ? 0.5 : 0,
                  duration: const Duration(milliseconds: 200),
                  child: const Icon(Icons.expand_more,
                      color: AppTheme.primaryColor),
                ),
              ],
            ),
          ),
        ),

        // 펼쳐진 종목 그리드 (열림: 아래로 펼침, 닫힘: 위로 슬라이드+페이드)
        AnimatedSize(
          duration: const Duration(milliseconds: 350),
          curve: _expanded ? Curves.easeOutBack : Curves.fastOutSlowIn,
          alignment: Alignment.topCenter,
          child: _expanded
              ? TweenAnimationBuilder<double>(
                  tween: Tween(begin: 0.0, end: 1.0),
                  duration: const Duration(milliseconds: 300),
                  curve: Curves.easeOutCubic,
                  builder: (context, value, child) => Opacity(
                    opacity: value,
                    child: Transform.translate(
                      offset: Offset(0, (1 - value) * -20),
                      child: child,
                    ),
                  ),
                  child: Padding(
                    padding: const EdgeInsets.only(top: 12),
                    child: GridView.count(
                      crossAxisCount: 4,
                      shrinkWrap: true,
                      physics: const NeverScrollableScrollPhysics(),
                      mainAxisSpacing: 8,
                      crossAxisSpacing: 8,
                      childAspectRatio: 0.9,
                      children: _sports.map((sport) {
                        final isSelected = widget.selected == sport.value;
                        return GestureDetector(
                          onTap: () {
                            setState(() => _expanded = false);
                            widget.onSelected(sport.value);
                          },
                          child: AnimatedContainer(
                            duration: const Duration(milliseconds: 180),
                            decoration: BoxDecoration(
                              color: isSelected
                                  ? AppTheme.primaryColor
                                      .withValues(alpha: 0.15)
                                  : const Color(0xFF2A2A2A),
                              borderRadius: BorderRadius.circular(12),
                              border: Border.all(
                                color: isSelected
                                    ? AppTheme.primaryColor
                                    : Colors.transparent,
                                width: 1.5,
                              ),
                            ),
                            child: Column(
                              mainAxisAlignment: MainAxisAlignment.center,
                              children: [
                                Icon(sport.icon,
                                    size: 24,
                                    color: isSelected
                                        ? AppTheme.primaryColor
                                        : AppTheme.textSecondary),
                                const SizedBox(height: 4),
                                Text(
                                  sport.label,
                                  style: TextStyle(
                                    fontWeight: isSelected
                                        ? FontWeight.w700
                                        : FontWeight.w500,
                                    fontSize: 11,
                                    color: isSelected
                                        ? AppTheme.primaryColor
                                        : AppTheme.textPrimary,
                                  ),
                                  textAlign: TextAlign.center,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                ),
                              ],
                            ),
                          ),
                        );
                      }).toList(),
                    ),
                  ),
                )
              : const SizedBox.shrink(),
        ),
      ],
    );
  }
}
