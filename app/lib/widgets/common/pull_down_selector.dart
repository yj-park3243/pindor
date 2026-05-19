import 'package:flutter/material.dart';
import 'package:pull_down_button/pull_down_button.dart';
import '../../config/theme.dart';

/// 셀렉트 항목 모델
class PullDownSelectorItem<T> {
  final T value;
  final String label;
  final IconData? icon;

  const PullDownSelectorItem({
    required this.value,
    required this.label,
    this.icon,
  });
}

/// 랭킹 화면 스타일 PullDown 셀렉트박스.
///
/// [items]가 비면 [emptyLabel]을 비활성 항목으로 표시한다.
/// 기존 [_SelectorTrigger] 모양을 그대로 사용한다.
class PullDownSelector<T> extends StatelessWidget {
  final List<PullDownSelectorItem<T>> items;
  final T? selected;
  final ValueChanged<T> onSelected;
  final String placeholder;
  final IconData placeholderIcon;
  final String emptyLabel;

  const PullDownSelector({
    super.key,
    required this.items,
    required this.selected,
    required this.onSelected,
    this.placeholder = '선택',
    this.placeholderIcon = Icons.arrow_drop_down_rounded,
    this.emptyLabel = '항목이 없습니다',
  });

  @override
  Widget build(BuildContext context) {
    final selectedItem = items.where((i) => i.value == selected).firstOrNull;
    final label = selectedItem?.label ?? placeholder;
    final icon = selectedItem?.icon ?? placeholderIcon;

    return PullDownButton(
      itemBuilder: (context) {
        if (items.isEmpty) {
          return [
            PullDownMenuItem(
              title: emptyLabel,
              enabled: false,
              onTap: () {},
            ),
          ];
        }
        return [
          for (final item in items)
            PullDownMenuItem.selectable(
              title: item.label,
              icon: item.icon,
              selected: item.value == selected,
              onTap: () => onSelected(item.value),
            ),
        ];
      },
      buttonBuilder: (context, showMenu) => _SelectorTrigger(
        icon: icon,
        label: label,
        onTap: showMenu,
      ),
    );
  }
}

/// 셀렉트 트리거 버튼 UI (랭킹 화면과 동일한 스타일)
class _SelectorTrigger extends StatelessWidget {
  final IconData icon;
  final String label;
  final VoidCallback onTap;

  const _SelectorTrigger({
    required this.icon,
    required this.label,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      behavior: HitTestBehavior.opaque,
      child: Container(
        height: 40,
        padding: const EdgeInsets.symmetric(horizontal: 12),
        decoration: BoxDecoration(
          color: const Color(0xFF1E1E1E),
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: const Color(0xFF2A2A2A)),
        ),
        child: Row(
          children: [
            Icon(icon, size: 16, color: AppTheme.primaryColor),
            const SizedBox(width: 6),
            Expanded(
              child: Text(
                label,
                style: const TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w600,
                  color: AppTheme.textPrimary,
                ),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
            ),
            const Icon(
              Icons.keyboard_arrow_down_rounded,
              size: 18,
              color: AppTheme.textSecondary,
            ),
          ],
        ),
      ),
    );
  }
}
