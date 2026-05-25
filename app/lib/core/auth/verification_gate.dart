import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../config/router.dart';
import '../network/api_client.dart';
import '../../providers/auth_provider.dart';
import '../widgets/app_dialog.dart';

/// 본인인증이 필요한 액션(매칭 요청·게시판 글쓰기) 진입 전에 호출한다.
/// - 이미 인증돼 있으면 true 반환 → 호출부가 그대로 진행.
/// - 미인증이면 confirm 다이얼로그를 띄우고, 확인 시 본인인증 화면으로 이동한다.
///   어느 경우든 false 반환 → 호출부는 원래 동작을 중단해야 한다.
Future<bool> ensurePhoneVerified(BuildContext context, WidgetRef ref) async {
  final verified = ref.read(authStateProvider).valueOrNull?.isVerified ?? false;
  if (verified) return true;

  final ok = await AppDialog.confirm(
    context,
    title: '본인인증 필요',
    desc: '본인인증이 필요한 서비스입니다.\n본인인증 하시겠습니까?',
    okLabel: '본인인증',
  );
  if (ok && context.mounted) {
    context.push(AppRoutes.phoneVerification);
  }
  return false;
}

/// API 호출 결과로 KCP_005(본인인증 필요) 에러가 발생한 경우 다이얼로그를 표시한다.
/// - KCP_005이면 다이얼로그를 띄우고 true 반환 (호출부는 원래 동작 중단).
/// - 다른 에러이면 false 반환 (호출부가 직접 처리).
Future<bool> handleVerificationError(BuildContext context, dynamic error) async {
  if (error is! ApiException || error.code != 'KCP_005') return false;

  if (!context.mounted) return true;
  final ok = await AppDialog.confirm(
    context,
    title: '본인인증 필요',
    desc: '본인인증이 필요한 서비스입니다.\n본인인증 하시겠습니까?',
    okLabel: '본인인증',
  );
  if (ok && context.mounted) {
    context.push(AppRoutes.phoneVerification);
  }
  return true;
}
