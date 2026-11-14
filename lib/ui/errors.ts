export const STALE_MSG = 'Danh sách đã thay đổi, đã tải lại';
/** A 409 without a known code: never claim the list changed (STALE comes only from code STALE). */
export const CONFLICT_MSG = 'Thao tác xung đột với trạng thái hiện tại, hãy tải lại trang';
const UPLOAD_BROKEN = 'Dữ liệu tải lên bị lỗi, hãy thử lại';

const CONFLICT: Record<string, string> = {
  DESCRIBING: 'Dự án đang được mô tả, thử lại sau',
  STALE: STALE_MSG,
  JOB_ACTIVE: 'Đã có tác vụ đang chạy',
  NO_SEGMENTS: 'Dự án chưa có đoạn nào',
  INCOMPLETE: 'Còn đoạn chưa chọn bình luận',
  NO_PROXY: 'Video xem trước chưa sẵn sàng',
  NO_DESCRIPTIONS: 'Chưa có đoạn nào có mô tả để tạo bình luận',
  CONFIRM_REQUIRED: 'Cần xác nhận trước khi thay thế',
  COMMENTING: 'Đang tạo bình luận, thử lại sau',
  LAST_ADMIN: 'Không thể xóa hoặc hạ quyền quản trị viên cuối cùng',
  EMAIL_EXISTS: 'Email này đã có trong danh sách',
  KEY_EXISTS: 'API key này đã tồn tại',
  NOT_RAW: 'Chỉ video thô mới cần xuất video có số',
  UPLOAD_COMPLETED: 'Video của dự án này đã được tải lên xong',
  UPLOAD_MISMATCH: 'Tệp khác với tệp đang tải dở, hãy tạo dự án mới',
};
const BAD_REQUEST: Record<string, string> = {
  INVALID_USER: 'Email hoặc vai trò không hợp lệ',
  INVALID_SETTING: 'Giá trị cài đặt không hợp lệ',
  UNKNOWN_SETTING: 'Cài đặt không được hỗ trợ',
  MISSING_PLACEHOLDER: 'Prompt mô tả phải chứa {N}',
  INVALID_PROMPT: 'Nội dung prompt không hợp lệ (20 đến 60000 ký tự)',
  UNSUPPORTED_FILE_TYPE: 'Chỉ hỗ trợ tệp mp4, mov, mkv hoặc webm',
  INVALID_UPLOAD: 'Thông tin tải lên không hợp lệ',
  INVALID_KEY: 'Cần nhập tên và giá trị API key',
};
const UNPROCESSABLE: Record<string, string> = {
  CHUNK_SIZE_MISMATCH: UPLOAD_BROKEN,
  UPLOAD_SIZE_MISMATCH: UPLOAD_BROKEN,
};
const NOT_FOUND: Record<string, string> = {
  OPTION_NOT_FOUND: 'Không tìm thấy phương án bình luận',
  USER_NOT_FOUND: 'Không tìm thấy người dùng',
  VERSION_NOT_FOUND: 'Không tìm thấy phiên bản prompt',
};

/** Vietnamese text for an API error. Only the status and the stable `code` are used; server text is never shown. */
export function errorMessage(status: number, body?: string | { code?: unknown } | null): string {
  const code = typeof body === 'string' ? body : typeof body?.code === 'string' ? body.code : undefined;
  if (status === 409) return (code && CONFLICT[code]) || CONFLICT_MSG;
  if (status === 413) return 'Tệp quá lớn';
  if (status === 422) return (code && UNPROCESSABLE[code]) || 'Giá trị không hợp lệ, vị trí đoạn nằm ngoài phạm vi cho phép';
  if (status === 400) return (code && BAD_REQUEST[code]) || 'Yêu cầu không hợp lệ';
  if (status === 415) return 'Yêu cầu không đúng định dạng, hãy tải lại trang';
  if (status === 403 && code === 'BAD_ORIGIN') return 'Yêu cầu bị từ chối vì không xuất phát từ trang của ứng dụng';
  if (status === 401 || status === 403) return 'Bạn không có quyền thực hiện thao tác này';
  if (status === 404) return (code && NOT_FOUND[code]) || 'Không tìm thấy dữ liệu';
  if (status >= 500) return 'Lỗi máy chủ, vui lòng thử lại sau';
  return 'Không thể hoàn tất thao tác';
}

/** Reads a failed response and returns its Vietnamese message. */
export async function responseError(res: { status: number; json: () => Promise<unknown> }): Promise<string> {
  let body: { code?: unknown } | null = null;
  try {
    body = (await res.json()) as { code?: unknown };
  } catch {
    /* no JSON body */
  }
  return errorMessage(res.status, body);
}

const JOB_FAILED: Record<string, string> = {
  comment: 'Tạo bình luận thất bại. Vui lòng thử lại.',
  describe: 'Mô tả thất bại. Vui lòng thử lại.',
  render: 'Xuất video thất bại. Vui lòng thử lại.',
  burn_in: 'Xuất video thất bại. Vui lòng thử lại.',
};

/** Generic Vietnamese text for a failed job; the job's own error text (often English) is never shown. */
export function jobFailedMessage(type: string | undefined): string {
  return (type && JOB_FAILED[type]) || 'Xử lý video thất bại. Vui lòng thử lại.';
}
