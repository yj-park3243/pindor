import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';
import '../../config/theme.dart';
import '../../core/utils/permission_helper.dart';
import '../../providers/auth_provider.dart';
import '../../providers/matching_provider.dart';
import '../../repositories/game_repository.dart';
import '../../repositories/matching_repository.dart';
import '../../repositories/upload_repository.dart';
import 'app_toast.dart';
import 'safe_bottom_sheet.dart';
import '../../core/network/api_client.dart';
import '../../core/error/error_reporter.dart';

/// 승부 결과 입력 바텀시트
///
/// [matchId] 매칭 ID (필수)
/// [opponentNickname] 상대 닉네임 (있으면 "vs 닉네임" 표시)
/// [onSubmitted] 제출 완료 콜백
void showGameResultSheet(
  BuildContext context, {
  required WidgetRef ref,
  required String matchId,
  String? opponentNickname,
  VoidCallback? onSubmitted,
  bool insetForBottomNav = false,
}) {
  String? selectedResult;
  int mannerScore = 5; // 기본 5점, 사용자가 1~5 사이로 조정 가능
  bool isSubmitting = false;
  final List<File> photos = [];

  showAppBottomSheet(
    context: context,
    backgroundColor: Colors.transparent,
    isScrollControlled: true,
    insetForBottomNav: insetForBottomNav,
    builder: (ctx) => StatefulBuilder(
      builder: (ctx, setSheetState) {
        final canSubmit = !isSubmitting;

        return Padding(
          padding: EdgeInsets.only(bottom: MediaQuery.of(ctx).viewInsets.bottom),
          child: Container(
            decoration: const BoxDecoration(
              color: Color(0xFF1E1E1E),
              borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
            ),
            padding: EdgeInsets.fromLTRB(24, 20, 24, MediaQuery.of(ctx).padding.bottom + 20),
            child: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  // 핸들
                  Container(
                    width: 36,
                    height: 4,
                    decoration: BoxDecoration(
                      color: const Color(0xFF2A2A2A),
                      borderRadius: BorderRadius.circular(2),
                    ),
                  ),
                  const SizedBox(height: 20),
                  const Text(
                    '승부 결과',
                    style: TextStyle(
                        fontSize: 18,
                        fontWeight: FontWeight.w800,
                        color: Colors.white),
                  ),
                  if (opponentNickname != null) ...[
                    const SizedBox(height: 8),
                    Text(
                      'vs $opponentNickname',
                      style: const TextStyle(
                          fontSize: 14, color: AppTheme.textSecondary),
                    ),
                  ],
                  const SizedBox(height: 24),

                  // 승/무/패 버튼
                  Row(
                    children: [
                      _resultOptionButton('승리', 'WIN',
                          Icons.emoji_events_rounded, Colors.blue,
                          selected: selectedResult,
                          onTap: (v) =>
                              setSheetState(() => selectedResult = v)),
                      const SizedBox(width: 10),
                      _resultOptionButton('무승부', 'DRAW',
                          Icons.handshake_rounded, const Color(0xFF6B7280),
                          selected: selectedResult,
                          onTap: (v) =>
                              setSheetState(() => selectedResult = v)),
                      const SizedBox(width: 10),
                      _resultOptionButton(
                          '패배',
                          'LOSS',
                          Icons.sentiment_very_dissatisfied_rounded,
                          Colors.red,
                          selected: selectedResult,
                          onTap: (v) =>
                              setSheetState(() => selectedResult = v)),
                    ],
                  ),

                  const SizedBox(height: 20),

                  // 사진 첨부 (선택)
                  const Align(
                    alignment: Alignment.centerLeft,
                    child: Text('사진 첨부 (선택)',
                        style: TextStyle(
                            fontSize: 13,
                            fontWeight: FontWeight.w600,
                            color: AppTheme.textSecondary)),
                  ),
                  const SizedBox(height: 8),
                  Row(
                    children: [
                      ...photos.asMap().entries.map((entry) {
                        return Padding(
                          padding: const EdgeInsets.only(right: 10),
                          child: Stack(
                            clipBehavior: Clip.none,
                            children: [
                              ClipRRect(
                                borderRadius: BorderRadius.circular(10),
                                child: Image.file(entry.value,
                                    width: 72, height: 72, fit: BoxFit.cover),
                              ),
                              Positioned(
                                top: -4,
                                right: -4,
                                child: GestureDetector(
                                  onTap: () => setSheetState(
                                      () => photos.removeAt(entry.key)),
                                  child: Container(
                                    width: 22,
                                    height: 22,
                                    decoration: const BoxDecoration(
                                        color: Colors.red,
                                        shape: BoxShape.circle),
                                    child: const Icon(Icons.close,
                                        size: 14, color: Colors.white),
                                  ),
                                ),
                              ),
                            ],
                          ),
                        );
                      }),
                      if (photos.length < 2)
                        GestureDetector(
                          onTap: () async {
                            final source =
                                await showAppBottomSheet<ImageSource>(
                              context: ctx,
                              backgroundColor: const Color(0xFF1E1E1E),
                              insetForBottomNav: insetForBottomNav,
                              shape: const RoundedRectangleBorder(
                                  borderRadius: BorderRadius.vertical(
                                      top: Radius.circular(16))),
                              builder: (innerCtx) => Column(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  ListTile(
                                    leading: const Icon(
                                        Icons.photo_camera_rounded,
                                        color: Colors.white),
                                    title: const Text('카메라',
                                        style:
                                            TextStyle(color: Colors.white)),
                                    onTap: () => Navigator.pop(
                                        innerCtx, ImageSource.camera),
                                  ),
                                  ListTile(
                                    leading: const Icon(
                                        Icons.photo_library_rounded,
                                        color: Colors.white),
                                    title: const Text('갤러리',
                                        style:
                                            TextStyle(color: Colors.white)),
                                    onTap: () => Navigator.pop(
                                        innerCtx, ImageSource.gallery),
                                  ),
                                ],
                              ),
                            );
                            if (source == null) return;

                            // 카메라만 권한 체크 (갤러리는 PHPicker로 권한 불필요)
                            if (source == ImageSource.camera) {
                              final granted = await PermissionHelper.requestCamera(ctx);
                              if (!granted) return;
                            }

                            final picker = ImagePicker();
                            final xFile = await picker.pickImage(
                                source: source,
                                imageQuality: 80,
                                maxWidth: 1200,
                                maxHeight: 1200);
                            if (xFile != null) {
                              setSheetState(() => photos.add(File(xFile.path)));
                            }
                          },
                          child: Container(
                            width: 72,
                            height: 72,
                            decoration: BoxDecoration(
                              color: const Color(0xFF2A2A2A),
                              borderRadius: BorderRadius.circular(10),
                              border:
                                  Border.all(color: const Color(0xFF3A3A3A)),
                            ),
                            child: Column(
                              mainAxisAlignment: MainAxisAlignment.center,
                              children: [
                                const Icon(Icons.add_a_photo_rounded,
                                    size: 24, color: AppTheme.textSecondary),
                                const SizedBox(height: 2),
                                Text('${photos.length}/2',
                                    style: const TextStyle(
                                        fontSize: 10,
                                        color: AppTheme.textSecondary)),
                              ],
                            ),
                          ),
                        ),
                    ],
                  ),
                  if (photos.isEmpty) ...[
                    const SizedBox(height: 6),
                    const Align(
                      alignment: Alignment.centerLeft,
                      child: Text(
                          '인증 사진을 첨부해주세요 (ex. 당구대, 코트, 경기장 등)',
                          style: TextStyle(
                              fontSize: 11, color: AppTheme.textDisabled)),
                    ),
                  ],

                  const SizedBox(height: 20),

                  // 매너 점수
                  const Align(
                    alignment: Alignment.centerLeft,
                    child: Text('매너 점수',
                        style: TextStyle(
                            fontSize: 13,
                            fontWeight: FontWeight.w600,
                            color: AppTheme.textSecondary)),
                  ),
                  const SizedBox(height: 8),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: List.generate(5, (i) {
                      final score = i + 1;
                      return GestureDetector(
                        onTap: () =>
                            setSheetState(() => mannerScore = score),
                        child: Padding(
                          padding:
                              const EdgeInsets.symmetric(horizontal: 4),
                          child: Icon(
                            score <= mannerScore
                                ? Icons.star_rounded
                                : Icons.star_border_rounded,
                            size: 32,
                            color: score <= mannerScore
                                ? Colors.amber
                                : const Color(0xFF555555),
                          ),
                        ),
                      );
                    }),
                  ),

                  const SizedBox(height: 24),

                  // 제출 버튼
                  SizedBox(
                    width: double.infinity,
                    height: 52,
                    child: ElevatedButton(
                      key: const Key('game_result_submit_btn'),
                      onPressed: !canSubmit
                          ? null
                          : () async {
                              if (selectedResult == null) {
                                AppToast.warning('승부 결과를 선택해주세요.');
                                return;
                              }
                              setSheetState(() => isSubmitting = true);
                              try {
                                List<String> imageUrls = [];
                                if (photos.isNotEmpty) {
                                  final uploadRepo =
                                      ref.read(uploadRepositoryProvider);
                                  imageUrls =
                                      await uploadRepo.uploadGameProofs(
                                    photos.map((p) => p.path).toList(),
                                  );
                                }

                                final matchDetail = await ref
                                    .read(matchingRepositoryProvider)
                                    .getMatchDetail(matchId);
                                final gameId = matchDetail.gameId;
                                if (gameId == null) {
                                  AppToast.error('경기 정보를 찾을 수 없습니다.');
                                  setSheetState(
                                      () => isSubmitting = false);
                                  return;
                                }
                                final gameRepo =
                                    ref.read(gameRepositoryProvider);
                                final currentUser =
                                    ref.read(currentUserProvider);
                                final game =
                                    await gameRepo.getGameDetail(gameId);
                                // 시트가 열려있는 동안 3분 자동확정 등으로 이미 종결된 경기 —
                                // 제출 시도(GAME_002) 대신 시트를 닫고 안내한다
                                if (!game.isPending &&
                                    !game.isProofUploaded) {
                                  if (ctx.mounted) Navigator.pop(ctx);
                                  ref.invalidate(
                                      matchDetailProvider(matchId));
                                  ref.invalidate(matchListProvider(null));
                                  AppToast.info(
                                      '경기 결과가 이미 확정되어 입력할 수 없습니다.');
                                  return;
                                }
                                final isRequester =
                                    game.requesterUserId ==
                                        currentUser?.id;
                                final myProfileId = isRequester
                                    ? game.requesterProfileId
                                    : game.opponentProfileId;
                                final oppProfileId = isRequester
                                    ? game.opponentProfileId
                                    : game.requesterProfileId;
                                String? winnerId;
                                if (selectedResult == 'WIN') {
                                  winnerId = myProfileId;
                                }
                                if (selectedResult == 'LOSS') {
                                  winnerId = oppProfileId;
                                }

                                await gameRepo.submitGameResult(
                                  gameId,
                                  myResult: selectedResult!,
                                  winnerId: winnerId,
                                  mannerScore: mannerScore,
                                );

                                if (imageUrls.isNotEmpty) {
                                  await gameRepo.uploadProofUrls(
                                      gameId, imageUrls);
                                }

                                if (ctx.mounted) Navigator.pop(ctx);
                                ref.invalidate(
                                    matchDetailProvider(matchId));
                                ref.invalidate(matchListProvider(null));
                                onSubmitted?.call();
                              } catch (e, st) {
                                // 확인~제출 사이 자동확정이 끼어든 경우(GAME_002) —
                                // 에러가 아닌 확정 안내로 처리하고 시트를 닫는다 (에러 리포트 제외)
                                if (e is ApiException &&
                                    e.code == 'GAME_002') {
                                  if (ctx.mounted) Navigator.pop(ctx);
                                  ref.invalidate(
                                      matchDetailProvider(matchId));
                                  ref.invalidate(matchListProvider(null));
                                  AppToast.info(e.message);
                                  return;
                                }
                                // 서버에도 에러 기록 (app_error_logs)
                                try {
                                  await ErrorReporter.instance.reportError(
                                    e,
                                    st,
                                    screenName:
                                        'GameResultSheet.submit(matchId=$matchId)',
                                  );
                                } catch (_) {}
                                if (ctx.mounted) {
                                  setSheetState(
                                      () => isSubmitting = false);
                                  AppToast.error(extractErrorMessage(e, '결과 제출에 실패했습니다.'));
                                }
                              }
                            },
                      style: ElevatedButton.styleFrom(
                        backgroundColor: AppTheme.secondaryColor,
                        foregroundColor: Colors.white,
                        disabledBackgroundColor: const Color(0xFF2A2A2A),
                        shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(14)),
                      ),
                      child: isSubmitting
                          ? const SizedBox(
                              width: 22,
                              height: 22,
                              child: CircularProgressIndicator(
                                  strokeWidth: 2.5, color: Colors.white))
                          : const Text('결과 제출',
                              style: TextStyle(
                                  fontSize: 16,
                                  fontWeight: FontWeight.w700)),
                    ),
                  ),
                ],
              ),
            ),
          ),
        );
      },
    ),
  );
}

Widget _resultOptionButton(
  String label,
  String value,
  IconData icon,
  Color color, {
  required String? selected,
  required void Function(String) onTap,
}) {
  final isSelected = selected == value;
  return Expanded(
    child: GestureDetector(
      key: Key('game_result_option_$value'),
      onTap: () => onTap(value),
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 180),
        padding: const EdgeInsets.symmetric(vertical: 16),
        decoration: BoxDecoration(
          color: isSelected ? color.withOpacity(0.15) : const Color(0xFF2A2A2A),
          borderRadius: BorderRadius.circular(14),
          border: Border.all(
              color: isSelected ? color : Colors.transparent, width: 2),
        ),
        child: Column(
          children: [
            Icon(icon,
                size: 28,
                color: isSelected ? color : AppTheme.textSecondary),
            const SizedBox(height: 6),
            Text(label,
                style: TextStyle(
                    fontSize: 14,
                    fontWeight: FontWeight.w700,
                    color: isSelected ? color : AppTheme.textSecondary)),
          ],
        ),
      ),
    ),
  );
}
