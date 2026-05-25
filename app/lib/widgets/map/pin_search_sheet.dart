import 'dart:math';
import 'package:flutter/material.dart';
import 'package:flutter_naver_map/flutter_naver_map.dart';
import '../../config/theme.dart';
import '../../models/pin.dart';

/// 핀 검색 바텀 시트 — 핀 탭(지도)·홈그라운드 선택 등에서 공용 사용.
/// 이름/검색 키워드로 필터링하고, userLocation 이 주어지면 가까운 순으로 정렬한다.
class PinSearchSheet extends StatefulWidget {
  final List<Pin> allPins;
  final void Function(Pin pin) onPinSelected;
  final NLatLng? userLocation;

  const PinSearchSheet({
    super.key,
    required this.allPins,
    required this.onPinSelected,
    this.userLocation,
  });

  @override
  State<PinSearchSheet> createState() => _PinSearchSheetState();
}

class _PinSearchSheetState extends State<PinSearchSheet> {
  final _searchController = TextEditingController();
  final _searchFocusNode = FocusNode();
  List<Pin> _filtered = [];

  @override
  void initState() {
    super.initState();
    _filtered = _sortedByDistance(widget.allPins);
    _searchController.addListener(_onSearchChanged);
  }

  @override
  void dispose() {
    // 시트 dispose 시점에 키보드가 남는 케이스(드래그-다운 닫기 등) 방지.
    _searchFocusNode.unfocus();
    _searchFocusNode.dispose();
    _searchController.removeListener(_onSearchChanged);
    _searchController.dispose();
    super.dispose();
  }

  double _distanceTo(Pin pin) {
    final loc = widget.userLocation;
    if (loc == null) return double.maxFinite;
    const r = 6371.0;
    final dLat = (pin.centerLatitude - loc.latitude) * pi / 180;
    final dLng = (pin.centerLongitude - loc.longitude) * pi / 180;
    final a = sin(dLat / 2) * sin(dLat / 2) +
        cos(loc.latitude * pi / 180) * cos(pin.centerLatitude * pi / 180) * sin(dLng / 2) * sin(dLng / 2);
    return r * 2 * atan2(sqrt(a), sqrt(1 - a));
  }

  List<Pin> _sortedByDistance(List<Pin> pins) {
    final sorted = List<Pin>.from(pins);
    sorted.sort((a, b) => _distanceTo(a).compareTo(_distanceTo(b)));
    return sorted;
  }

  void _onSearchChanged() {
    final query = _searchController.text.trim().toLowerCase();
    setState(() {
      if (query.isEmpty) {
        _filtered = _sortedByDistance(widget.allPins);
      } else {
        _filtered = _sortedByDistance(widget.allPins.where((p) {
          if (p.name.toLowerCase().contains(query)) return true;
          for (final k in p.searchKeywords) {
            if (k.toLowerCase().contains(query)) return true;
          }
          return false;
        }).toList());
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      top: true,
      bottom: false,
      child: Container(
        height: MediaQuery.of(context).size.height * 0.75,
        decoration: const BoxDecoration(
          color: Color(0xFF1A1A1A),
          borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
        ),
        child: Column(
          children: [
            Container(
              margin: const EdgeInsets.only(top: 12),
              width: 40, height: 4,
              decoration: BoxDecoration(color: const Color(0xFF555555), borderRadius: BorderRadius.circular(2)),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 16, 8, 12),
              child: Row(children: [
                const Icon(Icons.search_rounded, color: AppTheme.primaryColor),
                const SizedBox(width: 8),
                const Text('핀 검색', style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700, color: Colors.white)),
                const Spacer(),
                IconButton(
                  icon: const Icon(Icons.close, color: Colors.white70),
                  onPressed: () {
                    FocusScope.of(context).unfocus();
                    Navigator.of(context).pop();
                  },
                ),
              ]),
            ),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: TextField(
                controller: _searchController,
                focusNode: _searchFocusNode,
                autofocus: true,
                style: const TextStyle(color: Colors.white),
                decoration: InputDecoration(
                  hintText: '핀 이름으로 검색',
                  hintStyle: TextStyle(color: Colors.white.withValues(alpha: 0.4)),
                  prefixIcon: Icon(Icons.search_rounded, color: Colors.white.withValues(alpha: 0.5)),
                  suffixIcon: _searchController.text.isNotEmpty
                      ? IconButton(icon: const Icon(Icons.clear, size: 18, color: Colors.white70), onPressed: () => _searchController.clear())
                      : null,
                  filled: true,
                  fillColor: const Color(0xFF2A2A2A),
                  border: OutlineInputBorder(borderRadius: BorderRadius.circular(12), borderSide: BorderSide.none),
                  contentPadding: const EdgeInsets.symmetric(vertical: 12),
                ),
              ),
            ),
            const SizedBox(height: 8),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 4),
              child: Row(children: [
                Text('${_filtered.length}개', style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: AppTheme.textSecondary)),
              ]),
            ),
            Divider(height: 1, color: Colors.white.withValues(alpha: 0.1)),
            Expanded(
              child: _filtered.isEmpty
                  ? const Center(child: Text('검색 결과가 없습니다.', style: TextStyle(color: AppTheme.textSecondary)))
                  : ListView.separated(
                      padding: const EdgeInsets.symmetric(vertical: 8),
                      itemCount: _filtered.length,
                      separatorBuilder: (_, __) => Divider(height: 1, indent: 16, endIndent: 16, color: Colors.white.withValues(alpha: 0.08)),
                      itemBuilder: (context, index) {
                        final pin = _filtered[index];
                        return ListTile(
                          leading: Container(
                            width: 40, height: 40,
                            decoration: BoxDecoration(color: AppTheme.primaryColor.withValues(alpha: 0.08), shape: BoxShape.circle),
                            child: const Icon(Icons.push_pin_outlined, size: 20, color: AppTheme.primaryColor),
                          ),
                          title: Text(pin.name, style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14, color: Colors.white)),
                          subtitle: Text('${pin.levelDisplayName} · 유저 ${pin.userCount}명',
                              style: const TextStyle(fontSize: 11, color: AppTheme.textSecondary)),
                          trailing: Icon(Icons.chevron_right, color: Colors.white.withValues(alpha: 0.3)),
                          onTap: () {
                            FocusScope.of(context).unfocus();
                            widget.onPinSelected(pin);
                          },
                        );
                      },
                    ),
            ),
            SizedBox(height: MediaQuery.of(context).padding.bottom + 8),
          ],
        ),
      ),
    );
  }
}
