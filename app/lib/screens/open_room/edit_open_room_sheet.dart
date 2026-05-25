import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../config/theme.dart';
import '../../core/network/api_client.dart';
import '../../models/open_room.dart';
import '../../providers/open_room_provider.dart';
import '../../repositories/open_room_repository.dart';
import '../../widgets/common/app_toast.dart';

/// 방 정보 편집 바텀 시트 (방장 전용, OPEN 상태만)
class EditOpenRoomSheet extends ConsumerStatefulWidget {
  final OpenRoom room;
  const EditOpenRoomSheet({super.key, required this.room});

  @override
  ConsumerState<EditOpenRoomSheet> createState() => _EditOpenRoomSheetState();
}

class _EditOpenRoomSheetState extends ConsumerState<EditOpenRoomSheet> {
  late final TextEditingController _titleController;
  late final TextEditingController _descController;
  bool _isSaving = false;

  @override
  void initState() {
    super.initState();
    _titleController = TextEditingController(text: widget.room.title ?? '');
    _descController =
        TextEditingController(text: widget.room.description ?? '');
  }

  @override
  void dispose() {
    _titleController.dispose();
    _descController.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    setState(() => _isSaving = true);
    try {
      final body = <String, dynamic>{};
      final title = _titleController.text.trim();
      final desc = _descController.text.trim();
      if (title.isNotEmpty) body['title'] = title;
      if (desc.isNotEmpty) body['description'] = desc;

      if (body.isEmpty) {
        Navigator.of(context).pop();
        return;
      }

      final repo = ref.read(openRoomRepositoryProvider);
      await repo.updateRoom(widget.room.id, body);
      ref.invalidate(openRoomDetailProvider(widget.room.id));

      if (mounted) {
        AppToast.success('번개 정보가 수정되었습니다.');
        Navigator.of(context).pop();
      }
    } catch (e) {
      if (mounted) AppToast.error(extractErrorMessage(e, '수정에 실패했습니다.'));
    } finally {
      if (mounted) setState(() => _isSaving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.only(
        bottom: MediaQuery.of(context).viewInsets.bottom,
      ),
      child: Container(
        padding: const EdgeInsets.all(20),
        decoration: const BoxDecoration(
          color: AppTheme.cardLight,
          borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Center(
              child: Container(
                width: 40,
                height: 4,
                decoration: BoxDecoration(
                  color: AppTheme.borderColor,
                  borderRadius: BorderRadius.circular(2),
                ),
              ),
            ),
            const SizedBox(height: 16),
            const Text(
              '번개 정보 편집',
              style: TextStyle(
                  color: AppTheme.textPrimary,
                  fontSize: 18,
                  fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: 20),
            const Text('번개 제목',
                style: TextStyle(color: AppTheme.textSecondary, fontSize: 13)),
            const SizedBox(height: 6),
            TextField(
              controller: _titleController,
              maxLength: 50,
              style: const TextStyle(color: AppTheme.textPrimary),
              decoration: _inputDec('번개 제목을 입력하세요'),
            ),
            const SizedBox(height: 16),
            const Text('번개 소개',
                style: TextStyle(color: AppTheme.textSecondary, fontSize: 13)),
            const SizedBox(height: 6),
            TextField(
              controller: _descController,
              maxLength: 200,
              maxLines: 3,
              style: const TextStyle(color: AppTheme.textPrimary),
              decoration: _inputDec('번개 소개를 입력하세요'),
            ),
            const SizedBox(height: 20),
            SizedBox(
              width: double.infinity,
              child: ElevatedButton(
                onPressed: _isSaving ? null : _save,
                style: ElevatedButton.styleFrom(
                  backgroundColor: AppTheme.primaryColor,
                  padding: const EdgeInsets.symmetric(vertical: 14),
                  shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(10)),
                ),
                child: _isSaving
                    ? const SizedBox(
                        width: 20,
                        height: 20,
                        child: CircularProgressIndicator(
                            strokeWidth: 2, color: Colors.white))
                    : const Text('저장',
                        style: TextStyle(
                            color: Colors.white,
                            fontWeight: FontWeight.w700)),
              ),
            ),
          ],
        ),
      ),
    );
  }

  InputDecoration _inputDec(String hint) => InputDecoration(
        hintText: hint,
        hintStyle: const TextStyle(color: AppTheme.textTertiary),
        filled: true,
        fillColor: AppTheme.cardHiLight,
        border: OutlineInputBorder(
            borderRadius: BorderRadius.circular(10),
            borderSide: const BorderSide(color: AppTheme.borderColor)),
        enabledBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(10),
            borderSide: const BorderSide(color: AppTheme.borderColor)),
        focusedBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(10),
            borderSide: const BorderSide(color: AppTheme.primaryColor)),
        contentPadding:
            const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      );
}
