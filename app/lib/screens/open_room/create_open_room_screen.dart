import 'package:flutter/material.dart';
import 'package:flutter_naver_map/flutter_naver_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../config/theme.dart';
import '../../config/sport_rules.dart';
import '../../config/sports.dart';
import '../../core/auth/verification_gate.dart';
import '../../core/network/api_client.dart';
import '../../models/open_room.dart';
import '../../providers/auth_provider.dart';
import '../../providers/open_room_provider.dart';
import '../../repositories/open_room_repository.dart';
import '../../widgets/common/address_search_sheet.dart';
import '../../widgets/common/app_toast.dart';
import '../../widgets/common/sport_selector.dart';

/// 번개 만들기에서 노출하는 종목 목록 (kOpenRoomSports와 동일 순서).
/// 공용 [SportSelector]에 전달할 아이콘/라벨 매핑.
const _kOpenRoomSportItems = <SportItem>[
  SportItem('GOLF', '골프', Icons.sports_golf_rounded),
  SportItem('BILLIARDS', '당구', Icons.sports_bar_rounded),
  SportItem('BILLIARDS_4BALL', '당구 4구', Icons.sports_bar_rounded),
  SportItem('BILLIARDS_3CUSHION', '당구 3쿠션', Icons.sports_bar_rounded),
  SportItem('TENNIS', '테니스', Icons.sports_tennis_rounded),
  SportItem('BADMINTON', '배드민턴', Icons.sports_cricket_rounded),
  SportItem('TABLE_TENNIS', '탁구', Icons.sports_handball_rounded),
  SportItem('BOWLING', '볼링', Icons.sports_baseball_rounded),
  SportItem('SOCCER', '축구', Icons.sports_soccer_rounded),
  SportItem('BASKETBALL', '농구', Icons.sports_basketball_rounded),
  SportItem('BASEBALL', '야구', Icons.sports_baseball_rounded),
  SportItem('POLICE_AND_THIEF', '경찰과 도둑', Icons.local_police_rounded),
];

/// 번개 생성 화면 (§5.4)
class CreateOpenRoomScreen extends ConsumerStatefulWidget {
  const CreateOpenRoomScreen({super.key});

  @override
  ConsumerState<CreateOpenRoomScreen> createState() =>
      _CreateOpenRoomScreenState();
}

class _CreateOpenRoomScreenState extends ConsumerState<CreateOpenRoomScreen> {
  final _formKey = GlobalKey<FormState>();
  final _titleController = TextEditingController();
  final _descController = TextEditingController();
  final _placeSearchController = TextEditingController();
  final _venueDetailController = TextEditingController();

  String _selectedSport = kOpenRoomSports.first;
  DateTime? _scheduledDate;
  TimeOfDay? _scheduledTime;
  String? _venueBaseAddress; // 카카오 검색으로 선택된 주소
  double? _venueLatitude;
  double? _venueLongitude;
  int _maxMembers = 2;
  bool _isBetting = false;
  String _genderConstraint = 'ANY'; // ANY | MALE_ONLY | FEMALE_ONLY
  bool _isSubmitting = false;
  bool _isSearchingPlace = false;
  List<PlaceSearchResult> _placeResults = [];
  bool _showPlaceResults = false;

  NaverMapController? _venueMapController;

  @override
  void initState() {
    super.initState();
    _updateDefaultMaxMembers();
  }

  @override
  void dispose() {
    _titleController.dispose();
    _descController.dispose();
    _placeSearchController.dispose();
    _venueDetailController.dispose();
    super.dispose();
  }

  void _updateDefaultMaxMembers() {
    final rule = kSportRoomMemberRules[_selectedSport];
    if (rule == null) return;
    switch (rule) {
      case MemberRuleRange r:
        _maxMembers = r.min;
      case MemberRuleEnum e:
        _maxMembers = e.allowed.first;
    }
  }

  /// Daum 우편번호 바텀 시트 → 카카오 geocode → 좌표 채움
  Future<void> _openAddressSheet() async {
    FocusScope.of(context).unfocus();
    final result = await showAddressSearchSheet(context);
    if (result == null) return;
    setState(() => _isSearchingPlace = true);
    try {
      final repo = ref.read(openRoomRepositoryProvider);
      final geo = await repo.geocodeAddress(result.queryAddress);
      if (!mounted) return;
      setState(() {
        _venueBaseAddress = result.fullAddress;
        _venueLatitude = geo['latitude'] as double?;
        _venueLongitude = geo['longitude'] as double?;
      });
      // 지도 컨트롤러 준비 시 카메라 이동
      if (_venueLatitude != null && _venueLongitude != null) {
        _venueMapController?.updateCamera(
          NCameraUpdate.withParams(
            target: NLatLng(_venueLatitude!, _venueLongitude!),
            zoom: 15,
          ),
        );
      }
    } catch (e) {
      if (mounted) {
        AppToast.error(extractErrorMessage(e, '주소 변환에 실패했습니다.'));
      }
    } finally {
      if (mounted) setState(() => _isSearchingPlace = false);
    }
  }

  Future<void> _searchPlace(String query) async {
    if (query.trim().isEmpty) {
      setState(() {
        _placeResults = [];
        _showPlaceResults = false;
      });
      return;
    }
    setState(() => _isSearchingPlace = true);
    try {
      final repo = ref.read(openRoomRepositoryProvider);
      final results = await repo.searchPlaces(query.trim());
      setState(() {
        _placeResults = results;
        _showPlaceResults = true;
      });
    } catch (e) {
      AppToast.error(extractErrorMessage(e, '주소 검색에 실패했습니다.'));
    } finally {
      if (mounted) setState(() => _isSearchingPlace = false);
    }
  }

  void _selectPlace(PlaceSearchResult place) {
    // 큰 주소: place_name + 도로명(또는 지번) 조합
    final baseAddr = place.roadAddress.isNotEmpty ? place.roadAddress : place.jibunAddress;
    final displayName = place.name + (baseAddr.isNotEmpty ? ' ($baseAddr)' : '');
    setState(() {
      _venueBaseAddress = displayName;
      _venueLatitude = place.latitude;
      _venueLongitude = place.longitude;
      _placeSearchController.text = place.name;
      _placeResults = [];
      _showPlaceResults = false;
    });
    FocusScope.of(context).unfocus();
    // 지도 컨트롤러가 준비된 경우 카메라 이동
    _venueMapController?.updateCamera(
      NCameraUpdate.scrollAndZoomTo(
        target: NLatLng(place.latitude, place.longitude),
        zoom: 15,
      ),
    );
  }

  Future<void> _pickDate() async {
    final now = DateTime.now();
    final picked = await showDatePicker(
      context: context,
      initialDate: now.add(const Duration(days: 1)),
      firstDate: now,
      lastDate: now.add(const Duration(days: 365)),
      builder: (context, child) => Theme(
        data: ThemeData.dark().copyWith(
          colorScheme: const ColorScheme.dark(
            primary: AppTheme.primaryColor,
            surface: AppTheme.cardLight,
          ),
        ),
        child: child!,
      ),
    );
    if (picked != null) setState(() => _scheduledDate = picked);
  }

  Future<void> _pickTime() async {
    final now = TimeOfDay.now();
    final picked = await showTimePicker(
      context: context,
      initialTime: now,
      builder: (context, child) => Theme(
        data: ThemeData.dark().copyWith(
          colorScheme: const ColorScheme.dark(
            primary: AppTheme.primaryColor,
            surface: AppTheme.cardLight,
          ),
        ),
        child: child!,
      ),
    );
    if (picked != null) setState(() => _scheduledTime = picked);
  }

  DateTime? get _scheduledAt {
    if (_scheduledDate == null || _scheduledTime == null) return null;
    return DateTime(
      _scheduledDate!.year,
      _scheduledDate!.month,
      _scheduledDate!.day,
      _scheduledTime!.hour,
      _scheduledTime!.minute,
    );
  }

  Future<void> _submit() async {
    if (!_formKey.currentState!.validate()) return;

    // 본인인증 게이트
    final verified = await ensurePhoneVerified(context, ref);
    if (!verified) return;

    // 클라이언트 검증
    final scheduled = _scheduledAt;
    if (scheduled == null) {
      AppToast.error('날짜와 시간을 선택해주세요.');
      return;
    }

    if (scheduled.isBefore(DateTime.now().add(const Duration(minutes: 30)))) {
      AppToast.error('경기 시각은 지금으로부터 30분 이상 이후여야 합니다.');
      return;
    }

    if (_venueBaseAddress == null || _venueLatitude == null || _venueLongitude == null) {
      AppToast.error('주소를 검색하여 선택해주세요.');
      return;
    }
    // 큰 주소 + 상세 주소 합산 (상세 주소 없으면 큰 주소만)
    final detail = _venueDetailController.text.trim();
    final venueName = detail.isNotEmpty ? '$_venueBaseAddress $detail' : _venueBaseAddress!;

    final rule = kSportRoomMemberRules[_selectedSport];
    if (rule != null && !rule.isValid(_maxMembers)) {
      AppToast.error('선택한 종목의 인원 규칙에 맞지 않습니다.');
      return;
    }

    setState(() => _isSubmitting = true);
    try {
      final repo = ref.read(openRoomRepositoryProvider);
      final room = await repo.createRoom({
        'sportType': _selectedSport,
        if (_titleController.text.trim().isNotEmpty)
          'title': _titleController.text.trim(),
        if (_descController.text.trim().isNotEmpty)
          'description': _descController.text.trim(),
        'venueName': venueName,
        'venueLatitude': _venueLatitude,
        'venueLongitude': _venueLongitude,
        'scheduledAt': scheduled.toIso8601String(),
        'maxMembers': _maxMembers,
        'isBetting': _isBetting,
        'genderConstraint': _genderConstraint,
      });

      // 목록 새로고침
      ref.read(openRoomListProvider.notifier).refresh();

      if (mounted) {
        AppToast.success('번개가 생성되었습니다!');
        context.pushReplacement('/open-rooms/${room.id}');
      }
    } catch (e) {
      if (mounted) {
        AppToast.error(extractErrorMessage(e, '번개 생성에 실패했습니다.'));
      }
    } finally {
      if (mounted) setState(() => _isSubmitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppTheme.backgroundDark,
      appBar: AppBar(
        backgroundColor: AppTheme.surfaceDark,
        elevation: 0,
        title: const Text(
          '번개 만들기',
          style: TextStyle(color: AppTheme.textPrimary, fontWeight: FontWeight.w700),
        ),
        leading: IconButton(
          icon: const Icon(Icons.arrow_back_ios, color: AppTheme.textPrimary),
          onPressed: () => context.pop(),
        ),
      ),
      body: GestureDetector(
        onTap: () => FocusScope.of(context).unfocus(),
        behavior: HitTestBehavior.opaque,
        child: Form(
        key: _formKey,
        child: ListView(
          keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
          padding: const EdgeInsets.all(20),
          children: [
            // 종목 선택 — 핀 상세와 동일한 공용 SportSelector 사용
            _buildSectionLabel('종목 *'),
            const SizedBox(height: 8),
            SportSelector(
              selected: _selectedSport,
              sports: _kOpenRoomSportItems,
              onSelected: (value) => setState(() {
                _selectedSport = value;
                _updateDefaultMaxMembers();
              }),
            ),
            const SizedBox(height: 20),

            // 날짜/시간
            _buildSectionLabel('경기 일시 *'),
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: _DateButton(
                    label: _scheduledDate != null
                        ? '${_scheduledDate!.year}/${_scheduledDate!.month}/${_scheduledDate!.day}'
                        : '날짜 선택',
                    onTap: _pickDate,
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: _DateButton(
                    label: _scheduledTime != null
                        ? '${_scheduledTime!.hour.toString().padLeft(2, '0')}:${_scheduledTime!.minute.toString().padLeft(2, '0')}'
                        : '시간 선택',
                    onTap: _pickTime,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 20),

            // 주소 검색
            _buildSectionLabel('주소 *'),
            const SizedBox(height: 8),
            _buildPlaceSearch(),
            const SizedBox(height: 20),

            // 최대 인원
            _buildSectionLabel('최대 인원 *'),
            const SizedBox(height: 8),
            _buildMemberSelector(),
            const SizedBox(height: 20),

            // 내기 여부 토글
            _buildBettingToggle(),
            const SizedBox(height: 20),

            // 성별 조건
            _buildSectionLabel('성별 조건'),
            const SizedBox(height: 8),
            _buildGenderSelector(),
            const SizedBox(height: 20),

            // 제목 (선택)
            _buildSectionLabel('번개 제목 (선택, 최대 50자)'),
            const SizedBox(height: 8),
            TextFormField(
              controller: _titleController,
              maxLength: 50,
              style: const TextStyle(color: AppTheme.textPrimary),
              decoration: _inputDecoration('예: 주말 골프 같이해요!'),
            ),
            const SizedBox(height: 20),

            // 소개 (선택)
            _buildSectionLabel('번개 소개 (선택, 최대 200자)'),
            const SizedBox(height: 8),
            TextFormField(
              controller: _descController,
              maxLength: 200,
              maxLines: 3,
              style: const TextStyle(color: AppTheme.textPrimary),
              decoration: _inputDecoration('번개에 대한 설명을 입력해주세요.'),
            ),
            const SizedBox(height: 32),

            // 제출 버튼
            SizedBox(
              width: double.infinity,
              child: ElevatedButton(
                onPressed: _isSubmitting ? null : _submit,
                style: ElevatedButton.styleFrom(
                  backgroundColor: AppTheme.primaryColor,
                  padding: const EdgeInsets.symmetric(vertical: 16),
                  shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(12)),
                  disabledBackgroundColor: AppTheme.textDisabled,
                ),
                child: _isSubmitting
                    ? const SizedBox(
                        width: 24,
                        height: 24,
                        child: CircularProgressIndicator(
                            color: Colors.white, strokeWidth: 2))
                    : const Text(
                        '번개 만들기',
                        style: TextStyle(
                            color: Colors.white,
                            fontSize: 16,
                            fontWeight: FontWeight.w700),
                      ),
              ),
            ),
          ],
        ),
        ),
      ),
    );
  }

  Widget _buildSectionLabel(String label) {
    return Text(
      label,
      style: const TextStyle(
          color: AppTheme.textSecondary,
          fontSize: 13,
          fontWeight: FontWeight.w600),
    );
  }

  Widget _buildPlaceSearch() {
    return Column(
      children: [
        // Daum 우편번호 바텀 시트 (kids 패턴 이식)
        SizedBox(
          width: double.infinity,
          child: OutlinedButton.icon(
            onPressed: _isSearchingPlace ? null : _openAddressSheet,
            icon: _isSearchingPlace
                ? const SizedBox(
                    width: 16,
                    height: 16,
                    child: CircularProgressIndicator(strokeWidth: 2))
                : const Icon(Icons.search, color: AppTheme.textSecondary),
            label: Text(
              _venueBaseAddress == null ? '주소 검색' : '주소 다시 선택',
              style: const TextStyle(
                color: AppTheme.textPrimary,
                fontWeight: FontWeight.w600,
              ),
            ),
            style: OutlinedButton.styleFrom(
              padding: const EdgeInsets.symmetric(vertical: 14),
              side: const BorderSide(color: AppTheme.borderColor),
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(10),
              ),
              backgroundColor: AppTheme.cardHiLight,
            ),
          ),
        ),
        if (_venueBaseAddress == null)
          const Padding(
            padding: EdgeInsets.only(top: 6, left: 4),
            child: Text(
              '* 주소를 선택해주세요.',
              style: TextStyle(color: AppTheme.rejectColor, fontSize: 12),
            ),
          ),
        if (_venueBaseAddress != null) ...[
          Container(
            margin: const EdgeInsets.only(top: 8),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: AppTheme.cardHiLight,
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: AppTheme.secondaryColor.withValues(alpha: 0.4)),
            ),
            child: Row(
              children: [
                const Icon(Icons.check_circle,
                    color: AppTheme.secondaryColor, size: 16),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    _venueBaseAddress!,
                    style: const TextStyle(
                        color: AppTheme.textPrimary, fontSize: 14),
                  ),
                ),
              ],
            ),
          ),
          // 상세 주소 입력 필드
          const SizedBox(height: 8),
          TextFormField(
            controller: _venueDetailController,
            style: const TextStyle(color: AppTheme.textPrimary),
            decoration: _inputDecoration('상세 주소 (선택) — 예: 2층 A호'),
          ),
          // 선택된 장소 지도 미리보기
          if (_venueLatitude != null && _venueLongitude != null)
            Container(
              margin: const EdgeInsets.only(top: 8),
              height: 200,
              clipBehavior: Clip.hardEdge,
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: AppTheme.borderColor),
              ),
              child: NaverMap(
                options: NaverMapViewOptions(
                  initialCameraPosition: NCameraPosition(
                    target: NLatLng(_venueLatitude!, _venueLongitude!),
                    zoom: 15,
                  ),
                  extent: const NLatLngBounds(
                    southWest: NLatLng(33.0, 124.5),
                    northEast: NLatLng(38.7, 132.0),
                  ),
                  mapType: NMapType.basic,
                  locationButtonEnable: false,
                  rotationGesturesEnable: false,
                  scrollGesturesEnable: false,
                  zoomGesturesEnable: false,
                  tiltGesturesEnable: false,
                ),
                onMapReady: (controller) async {
                  _venueMapController = controller;
                  final marker = NMarker(
                    id: 'venue',
                    position: NLatLng(_venueLatitude!, _venueLongitude!),
                  );
                  await controller.addOverlay(marker);
                },
              ),
            ),
        ],
        if (_showPlaceResults && _placeResults.isNotEmpty)
          Container(
            margin: const EdgeInsets.only(top: 4),
            decoration: BoxDecoration(
              color: AppTheme.cardHiLight,
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: AppTheme.borderColor),
            ),
            child: Column(
              children: _placeResults
                  .take(5)
                  .map((place) => ListTile(
                        dense: true,
                        title: Text(
                          place.name,
                          style: const TextStyle(
                              color: AppTheme.textPrimary, fontSize: 14),
                        ),
                        subtitle: Text(
                          place.roadAddress.isNotEmpty
                              ? place.roadAddress
                              : place.jibunAddress,
                          style: const TextStyle(
                              color: AppTheme.textTertiary, fontSize: 12),
                        ),
                        onTap: () => _selectPlace(place),
                      ))
                  .toList(),
            ),
          ),
      ],
    );
  }

  Widget _buildMemberSelector() {
    final rule = kSportRoomMemberRules[_selectedSport];
    if (rule == null) return const SizedBox.shrink();

    switch (rule) {
      case MemberRuleRange r:
        return Column(
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text(
                  '${r.min}명',
                  style: const TextStyle(
                      color: AppTheme.textTertiary, fontSize: 12),
                ),
                Text(
                  '$_maxMembers명',
                  style: const TextStyle(
                      color: AppTheme.primaryColor,
                      fontSize: 16,
                      fontWeight: FontWeight.w700),
                ),
                Text(
                  '${r.max}명',
                  style: const TextStyle(
                      color: AppTheme.textTertiary, fontSize: 12),
                ),
              ],
            ),
            Slider(
              value: _maxMembers.toDouble(),
              min: r.min.toDouble(),
              max: r.max.toDouble(),
              divisions: r.max - r.min,
              activeColor: AppTheme.primaryColor,
              inactiveColor: AppTheme.borderColor,
              onChanged: (v) => setState(() => _maxMembers = v.round()),
            ),
          ],
        );

      case MemberRuleEnum e:
        return Row(
          children: e.allowed.map((v) {
            final isSelected = v == _maxMembers;
            return Padding(
              padding: const EdgeInsets.only(right: 12),
              child: ChoiceChip(
                label: Text('$v명'),
                selected: isSelected,
                onSelected: (_) => setState(() => _maxMembers = v),
                selectedColor: AppTheme.primaryColor.withValues(alpha: 0.2),
                labelStyle: TextStyle(
                  color: isSelected
                      ? AppTheme.primaryColor
                      : AppTheme.textSecondary,
                  fontWeight: isSelected ? FontWeight.w700 : FontWeight.normal,
                ),
                side: BorderSide(
                  color: isSelected
                      ? AppTheme.primaryColor
                      : AppTheme.borderColor,
                ),
                backgroundColor: AppTheme.cardLight,
              ),
            );
          }).toList(),
        );
    }
  }

  Widget _buildBettingToggle() {
    // 내기 비활성 종목(경찰과 도둑 등)은 토글 비활성 + 안내
    final noBetting = kNoBettingSports.contains(_selectedSport);
    if (noBetting && _isBetting) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _isBetting) setState(() => _isBetting = false);
      });
    }
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
      decoration: BoxDecoration(
        color: AppTheme.cardHiLight,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: AppTheme.borderColor),
      ),
      child: Row(
        children: [
          Icon(Icons.attach_money,
              color: noBetting ? AppTheme.textTertiary : AppTheme.primaryColor, size: 20),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              noBetting ? '내기 여부 (이 종목 미지원)' : '내기 여부',
              style: TextStyle(
                color: noBetting ? AppTheme.textTertiary : AppTheme.textPrimary,
                fontSize: 14,
                fontWeight: FontWeight.w500,
              ),
            ),
          ),
          Switch(
            value: _isBetting && !noBetting,
            activeColor: AppTheme.primaryColor,
            onChanged: noBetting ? null : (v) => setState(() => _isBetting = v),
          ),
        ],
      ),
    );
  }

  Widget _buildGenderSelector() {
    const options = [
      ('ANY', '상관없음'),
      ('MALE_ONLY', '남자만'),
      ('FEMALE_ONLY', '여자만'),
    ];
    final myGender = ref.read(currentUserProvider)?.gender; // 'MALE'|'M' | 'FEMALE'|'F' | null
    final isMale = myGender == 'MALE' || myGender == 'M';
    final isFemale = myGender == 'FEMALE' || myGender == 'F';
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: options.map((opt) {
            final selected = _genderConstraint == opt.$1;
            // 내 성별과 충돌하는 옵션 비활성화
            final blocked = (opt.$1 == 'MALE_ONLY' && isFemale) ||
                            (opt.$1 == 'FEMALE_ONLY' && isMale);
            return Expanded(
              child: Opacity(
                opacity: blocked ? 0.4 : 1.0,
                child: GestureDetector(
                  onTap: blocked ? null : () => setState(() => _genderConstraint = opt.$1),
                  child: Container(
                    margin: const EdgeInsets.symmetric(horizontal: 4),
                    padding: const EdgeInsets.symmetric(vertical: 12),
                    decoration: BoxDecoration(
                      color: blocked
                          ? AppTheme.cardLight
                          : selected
                              ? AppTheme.primaryColor.withValues(alpha: 0.15)
                              : AppTheme.cardHiLight,
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(
                        color: blocked
                            ? AppTheme.borderColor
                            : selected
                                ? AppTheme.primaryColor
                                : AppTheme.borderColor,
                      ),
                    ),
                    alignment: Alignment.center,
                    child: Text(
                      opt.$2,
                      style: TextStyle(
                        color: blocked
                            ? AppTheme.textDisabled
                            : selected
                                ? AppTheme.primaryColor
                                : AppTheme.textSecondary,
                        fontWeight: selected && !blocked ? FontWeight.w700 : FontWeight.w400,
                        fontSize: 13,
                      ),
                    ),
                  ),
                ),
              ),
            );
          }).toList(),
        ),
        if (isMale || isFemale)
          Padding(
            padding: const EdgeInsets.only(top: 6, left: 4),
            child: Text(
              isMale
                  ? '내 성별(남)과 충돌하는 옵션은 선택할 수 없습니다.'
                  : '내 성별(여)과 충돌하는 옵션은 선택할 수 없습니다.',
              style: const TextStyle(color: AppTheme.textTertiary, fontSize: 11),
            ),
          ),
      ],
    );
  }

  InputDecoration _inputDecoration(String hint) {
    return InputDecoration(
      hintText: hint,
      hintStyle: const TextStyle(color: AppTheme.textTertiary),
      filled: true,
      fillColor: AppTheme.cardHiLight,
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(10),
        borderSide: const BorderSide(color: AppTheme.borderColor),
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(10),
        borderSide: const BorderSide(color: AppTheme.borderColor),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(10),
        borderSide: const BorderSide(color: AppTheme.primaryColor),
      ),
      errorBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(10),
        borderSide: const BorderSide(color: AppTheme.rejectColor),
      ),
      contentPadding:
          const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
    );
  }
}

class _DateButton extends StatelessWidget {
  final String label;
  final VoidCallback onTap;

  const _DateButton({required this.label, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
        decoration: BoxDecoration(
          color: AppTheme.cardHiLight,
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: AppTheme.borderColor),
        ),
        child: Row(
          children: [
            Expanded(
              child: Text(
                label,
                style: TextStyle(
                  color: label.contains('선택')
                      ? AppTheme.textTertiary
                      : AppTheme.textPrimary,
                  fontSize: 14,
                ),
              ),
            ),
            const Icon(Icons.keyboard_arrow_down,
                color: AppTheme.textTertiary, size: 20),
          ],
        ),
      ),
    );
  }
}
