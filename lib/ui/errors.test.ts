import { describe, expect, it } from 'vitest';
import { CONFLICT_MSG, errorMessage, jobFailedMessage, STALE_MSG } from './errors';

const ascii = /^[\x00-\x7f]*$/;
describe('errorMessage', () => {
  const table: [number, string | undefined, string][] = [
    [409, 'DESCRIBING', 'Dự án đang được mô tả, thử lại sau'],
    [409, 'STALE', STALE_MSG],
    [409, undefined, CONFLICT_MSG],
    [409, 'SOMETHING_NEW', CONFLICT_MSG],
    [409, 'KEY_EXISTS', 'API key này đã tồn tại'],
    [409, 'NOT_RAW', 'Chỉ video thô mới cần xuất video có số'],
    [409, 'UPLOAD_COMPLETED', 'Video của dự án này đã được tải lên xong'],
    [409, 'UPLOAD_MISMATCH', 'Tệp khác với tệp đang tải dở, hãy tạo dự án mới'],
    [413, 'FILE_TOO_LARGE', 'Tệp quá lớn'],
    [413, undefined, 'Tệp quá lớn'],
    [422, 'CHUNK_SIZE_MISMATCH', 'Dữ liệu tải lên bị lỗi, hãy thử lại'],
    [422, 'UPLOAD_SIZE_MISMATCH', 'Dữ liệu tải lên bị lỗi, hãy thử lại'],
    [400, 'UNSUPPORTED_FILE_TYPE', 'Chỉ hỗ trợ tệp mp4, mov, mkv hoặc webm'],
    [400, 'INVALID_UPLOAD', 'Thông tin tải lên không hợp lệ'],
    [400, 'INVALID_KEY', 'Cần nhập tên và giá trị API key'],
    [409, 'JOB_ACTIVE', 'Đã có tác vụ đang chạy'],
    [409, 'NO_SEGMENTS', 'Dự án chưa có đoạn nào'],
    [409, 'NO_PROXY', 'Video xem trước chưa sẵn sàng'],
    [409, 'NO_DESCRIPTIONS', 'Chưa có đoạn nào có mô tả để tạo bình luận'],
    [409, 'COMMENTING', 'Đang tạo bình luận, thử lại sau'],
    [409, 'LAST_ADMIN', 'Không thể xóa hoặc hạ quyền quản trị viên cuối cùng'],
    [409, 'EMAIL_EXISTS', 'Email này đã có trong danh sách'],
    [400, 'INVALID_SETTING', 'Giá trị cài đặt không hợp lệ'],
    [400, 'MISSING_PLACEHOLDER', 'Prompt mô tả phải chứa {N}'],
    [404, 'USER_NOT_FOUND', 'Không tìm thấy người dùng'],
    [404, 'OPTION_NOT_FOUND', 'Không tìm thấy phương án bình luận'],
    [422, undefined,'Giá trị không hợp lệ, vị trí đoạn nằm ngoài phạm vi cho phép'],
    [400, undefined, 'Yêu cầu không hợp lệ'],
    [403, undefined, 'Bạn không có quyền thực hiện thao tác này'],
    [404, undefined, 'Không tìm thấy dữ liệu'],
    [500, undefined, 'Lỗi máy chủ, vui lòng thử lại sau'],
    [418, undefined, 'Không thể hoàn tất thao tác'],
    [415, 'UNSUPPORTED_MEDIA_TYPE', 'Yêu cầu không đúng định dạng, hãy tải lại trang'],
    [415, undefined, 'Yêu cầu không đúng định dạng, hãy tải lại trang'],
    [403, 'BAD_ORIGIN', 'Yêu cầu bị từ chối vì không xuất phát từ trang của ứng dụng'],
  ];
  it.each(table)('%i %s maps to Vietnamese', (status, code, msg) => {
    expect(errorMessage(status, code)).toBe(msg);
    expect(errorMessage(status, { code })).toBe(msg);
  });
  it('STALE comes only from code STALE; the conflict text says to reload', () => {
    expect(CONFLICT_MSG).toBe('Thao tác xung đột với trạng thái hiện tại, hãy tải lại trang');
    expect(errorMessage(409, { code: 'STALE' })).toBe(STALE_MSG);
    expect(errorMessage(409, {})).not.toBe(STALE_MSG);
    expect(errorMessage(409, null)).not.toBe(STALE_MSG);
  });
  it('never echoes server text', () => {
    expect(errorMessage(422, 'Segment 3 does not exist')).not.toMatch(/Segment/);
    expect(errorMessage(500, { code: undefined })).toMatch(/Lỗi/);
    expect(ascii.test(errorMessage(409, 'JOB_ACTIVE'))).toBe(false);
  });
});

describe('jobFailedMessage', () => {
  it('is a generic Vietnamese message per job type', () => {
    expect(jobFailedMessage('comment')).toBe('Tạo bình luận thất bại. Vui lòng thử lại.');
    expect(jobFailedMessage('describe')).toBe('Mô tả thất bại. Vui lòng thử lại.');
    expect(jobFailedMessage('render')).toBe('Xuất video thất bại. Vui lòng thử lại.');
    expect(jobFailedMessage('burn_in')).toBe('Xuất video thất bại. Vui lòng thử lại.');
    expect(jobFailedMessage('detect_cuts')).toBe('Xử lý video thất bại. Vui lòng thử lại.');
    expect(jobFailedMessage(undefined)).toBe('Xử lý video thất bại. Vui lòng thử lại.');
  });
});

describe('export error codes', () => {
  it('maps INCOMPLETE and NO_SEGMENTS to Vietnamese', async () => {
    const { errorMessage } = await import('./errors');
    expect(errorMessage(409, { code: 'INCOMPLETE' })).toBe('Còn đoạn chưa chọn bình luận');
    expect(errorMessage(409, { code: 'NO_SEGMENTS' })).toBe('Dự án chưa có đoạn nào');
  });
});
