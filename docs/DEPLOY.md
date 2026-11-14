# Triển khai Video Commentary Tool

> **CẢNH BÁO: `MODE=test` KHÔNG CÓ ĐĂNG NHẬP.**
> Ở `MODE=test`, bất kỳ ai truy cập được cổng của ứng dụng đều là **admin** mà không cần đăng nhập: xem và xoá mọi dự án, thêm/xoá API key Gemini, đổi quyền người dùng.
> **Không bao giờ mở cổng này ra ngoài localhost hoặc một mạng nội bộ tin cậy** (không mở ra Internet, không đặt sau reverse proxy công khai). Web và worker đều in cảnh báo `MODE=test` vào log khi khởi động.
> Dùng `MODE=production` (đăng nhập Google) cho mọi môi trường người khác truy cập được.

Tài liệu cho người vận hành máy chủ. Lệnh và tên biến môi trường giữ nguyên như trong repo.

## Trạng thái kiểm chứng (Verification status)

Đọc phần này trước. Ứng dụng chưa từng được chạy end-to-end trên một máy chủ thật.

Đã kiểm thử trong repo này (`npm test`: 563 test trong 57 file, tất cả đều qua trên pglite; `npm run build`; `npx tsc --noEmit`):
- Toàn bộ logic, API route handler, job handler, xuất Excel, burn-in số vào video: chạy trên **pglite** (Postgres nhúng, trong bộ nhớ).
- `e2e/flow.test.ts`: tạo dự án raw, upload video 3 đoạn (~9 giây, có âm thanh) qua route upload chia chunk, job `proxy` và `detect_cuts` qua code worker thật (claim + handler), gộp đoạn, đổi điểm bắt đầu, describe, comment, chọn phương án, xuất Excel (đọc lại bằng exceljs), render `numbered.mp4`. Phần kiểm tra burn-in chỉ gồm: kích thước video ra là số chẵn, và **vùng pixel góc dưới bên phải khác nhau** giữa một khung hình lúc số đang hiện (đầu đoạn) và một khung hình lúc số đã tắt (sau đó vài giây) của cùng đoạn. Test **không** đọc xem số nào được vẽ và **không** có khung hình đối chứng (ví dụ cùng thời điểm trên video không burn), nên chỉ chứng minh rằng có thứ gì đó thay đổi ở góc đó. **Gemini được giả lập ở tầng transport**; ffmpeg là ffmpeg thật chạy trên video sinh sẵn rất nhỏ.
- `npm run build` (Next.js production build) thành công.
- Mọi kiểm thử worker đều giả định **chỉ có một tiến trình worker** (xem "Xử lý sự cố"): ngưỡng dọn job chết lúc khởi động (15 giây) chỉ đúng với giả định này.

**Chưa từng chạy** (còn nợ):
- Một máy chủ **Postgres thật** (`DB_DRIVER=pg`). Bộ test chưa chạy với Postgres thật: cần chạy một lần `TEST_DATABASE_URL=postgres://... npm test` (xem bên dưới). Đây là việc còn nợ.
- **Gemini thật**: transport thật (`@google/genai`, upload file, sinh nội dung, Admin API kiểm tra key) chưa được gọi trực tiếp lần nào.
- **Trình duyệt thật**: giao diện chưa được mở và thao tác bằng tay hay bằng browser automation.
- **Đăng nhập Google thật ở production** (`MODE=production`): chỉ test bằng provider giả (đổi code lấy token được inject).
- **Mở file Excel bằng Excel thật**: file được đọc lại bằng exceljs, chưa mở bằng Microsoft Excel/LibreOffice.
- Upload nhiều chunk với video lớn (chỉ test trường hợp một chunk trong e2e; logic nhiều chunk có test đơn vị ở `lib/storage.test.ts`).

## Yêu cầu

- Node.js >= 20 và npm.
- **PostgreSQL**: BẮT BUỘC kể cả khi `MODE=test`. Dùng `DB_DRIVER=pg` (mặc định). `pglite` chỉ dành cho test và sẽ lỗi khi nằm trong bundle của Next server; không dùng cho vận hành.
- **ffmpeg và ffprobe của hệ thống** (ví dụ `apt install ffmpeg`), build với **libass** (filter `ass`, dùng để burn số vào video). Thứ tự tìm binary: `FFMPEG_PATH` / `FFPROBE_PATH` nếu đặt, rồi `ffmpeg` / `ffprobe` trong `PATH` (thử chạy `ffmpeg -version` một lần), cuối cùng mới tới `ffmpeg-static` / `ffprobe-static`. Hai gói này nằm trong devDependencies, chỉ là phương án dự phòng khi phát triển; production phải cài ffmpeg hệ thống. Kiểm tra libass: `ffmpeg -hide_banner -filters | grep ' ass '`.
- `tsx` nằm trong `dependencies` (dùng bởi `npm run worker`, `db:migrate`, `db:seed`, `cleanup`), nên cài production bằng `npm ci --omit=dev` vẫn chạy được (`npm run build` cần devDependencies như tailwind/postcss/typescript, nên hãy build trước rồi mới `npm prune --omit=dev`, hoặc build trên máy khác).
- Ổ đĩa đủ chỗ (xem "Cấu trúc DATA_DIR").
- Tuỳ chọn: `pm2` (`npm i -g pm2`) để chạy web và worker.

## Biến môi trường

Sao chép `.env.example` thành `.env` rồi sửa.

| Biến | Ý nghĩa |
| --- | --- |
| `MODE` | Bắt buộc, `test` hoặc `production`. `test`: không đăng nhập, luôn là admin cố định (chỉ để thử nghiệm). `production`: đăng nhập Google. Phải đặt **cả lúc `npm run build` lẫn lúc chạy** vì Edge middleware đọc biến này. |
| `DATABASE_URL` | Chuỗi kết nối Postgres, ví dụ `postgres://user:pass@localhost:5432/video_commentary`. |
| `DB_DRIVER` | `pg` (mặc định) hoặc `pglite` (chỉ test). |
| `DATA_DIR` | Nơi lưu video tải lên và video sinh ra (mặc định `./data`). |
| `KEY_ENCRYPTION_SECRET` | Khoá mã hoá API key Gemini lưu trong DB. Production: tối thiểu 32 ký tự. Đổi giá trị này sẽ làm các key đã lưu không giải mã được. |
| `SESSION_SECRET` | Ký cookie phiên. Production: tối thiểu 32 ký tự. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | OAuth Google. Bắt buộc khi `MODE=production`. |
| `APP_URL` | Tuỳ chọn nhưng nên đặt ở production. Origin công khai của ứng dụng (http/https, không có đường dẫn), ví dụ `https://app.example.com`. Khi đặt, `redirect_uri` của Google và địa chỉ chuyển hướng sau đăng nhập lấy từ biến này thay vì header Host (chống giả mạo Host). Không đặt thì dùng URL của request. |
| `FFMPEG_PATH`, `FFPROBE_PATH` | Đường dẫn tới ffmpeg/ffprobe nếu không có trong `PATH`. |
| `MAX_UPLOAD_BYTES` | Giới hạn kích thước video tải lên (mặc định 2 GiB). Không có trong `.env.example` nhưng được đọc nếu đặt. |
| `FONTS_DIR` | Tuỳ chọn: thư mục chứa `DejaVuSans-Bold.ttf`. Mặc định dùng `assets/fonts` của repo. |
| `WORKER_BOOT_SWEEP` | Tuỳ chọn, chỉ cho worker. Đặt `off` khi (và chỉ khi) chạy nhiều hơn một worker: tắt ngưỡng 15 giây lúc khởi động (xem "Xử lý sự cố"). Mặc định: bật. |
| `PROMPTS_DIR` | Tuỳ chọn: thư mục chứa các file prompt mặc định. Mặc định dùng `docs/prompts` của repo. |

Tạo secret: `openssl rand -base64 48`.

`assets/fonts` phải được đưa lên server cùng ứng dụng (đã nằm trong repo), hoặc trỏ `FONTS_DIR` tới thư mục khác có font đó. Thiếu font thì job burn-in báo lỗi rõ ràng.

## Cấu hình Google OAuth

1. Google Cloud Console, APIs & Services, Credentials, tạo "OAuth client ID" loại "Web application".
2. Authorized redirect URI: đúng `<APP_URL>/api/auth/callback`, ví dụ `https://app.example.com/api/auth/callback`.
3. Điền `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `APP_URL` vào `.env`.
4. Chỉ email có trong danh sách "Người dùng" (bảng `allowed_emails`) mới đăng nhập được.

## Chạy lần đầu

```bash
npm ci
cp .env.example .env        # rồi sửa các giá trị
set -a; . ./.env; set +a    # các lệnh npm bên dưới đọc biến từ môi trường
npm run db:migrate
npm run db:seed
npm run build
pm2 start ecosystem.config.cjs
```

- `npm run db:seed` thêm admin đầu tiên (`deadlinerunnerr@gmail.com`, cố định trong `db/seed.ts`) vào danh sách email được phép. Chạy lại không gây hại.
- `ecosystem.config.cjs` khai báo hai tiến trình: `web` (`npm run start`) và `worker` (`npm run worker`). File này tự đọc `.env` và truyền biến cho cả hai.
- `pm2 save` và `pm2 startup` để tự khởi động lại sau khi reboot.
- **Sau khi sửa `.env`**: `ecosystem.config.cjs` chỉ đọc `.env` khi pm2 nạp file này, nên phải chạy `pm2 restart ecosystem.config.cjs --update-env` (một `pm2 restart web` thường sẽ giữ biến cũ). Nếu đổi `MODE` thì phải `npm run build` lại trước.
- Chỉ chạy **một** tiến trình `worker` (không dùng `instances` > 1 hay cluster mode cho worker), xem "Xử lý sự cố".

### Quy tắc migrate một lần

Chỉ có một đường chạy migration: `npm run db:migrate`, do người vận hành chạy một lần cho mỗi lần nâng cấp, trước khi khởi động lại `web` và `worker`. Web server không tự migrate. **Worker không bao giờ migrate**; nếu bảng chưa có, worker dừng ngay với thông báo yêu cầu chạy `npm run db:migrate`. Đừng chạy migrate từ nhiều tiến trình cùng lúc.

## Cấu trúc DATA_DIR và dung lượng

```
DATA_DIR/<projectId>/
  chunks/        # các chunk upload dở dang (xoá sau khi ghép xong)
  upload.json    # tham số upload
  source.<ext>   # video gốc đã ghép (mp4, mov, mkv, webm)
  proxy.mp4      # bản proxy gửi cho Gemini và dùng để xem
  numbered.mp4   # video đã burn số (chế độ raw, sau khi bấm Render)
```

Dự trù khoảng **3 lần dung lượng video gốc cho mỗi dự án** (source + proxy + numbered). Ví dụ 100 dự án video 500 MB cần khoảng 150 GB.

## Dọn dẹp video cũ

`npm run cleanup -- --days 30 [--yes]`

- Tìm các dự án có `projects.updated_at` cũ hơn N ngày (cột này được cập nhật khi upload, xử lý proxy, render, describe, comment; không cập nhật cho mọi lần sửa đoạn).
- Xoá file video dưới `DATA_DIR/<projectId>/` (source, proxy, numbered, chunk dở dang, file `.tmp`) và đặt `source_path`, `proxy_path`, `numbered_path` về NULL. **Không bao giờ xoá dòng trong database**, không động tới đường dẫn ngoài `DATA_DIR`, từ chối symlink trỏ ra ngoài. Bỏ qua dự án đang có job queued/running.
- **Mặc định là dry-run**: không có `--yes` thì chỉ in ra những gì sẽ xoá. `--days` là bắt buộc, số nguyên >= 1.

**Luôn chạy dry-run trước và đọc kết quả** rồi mới thêm `--yes`. Xoá không thể khôi phục. Sau khi xoá, người dùng không xem lại được video và không render lại được số cho dự án đó (dữ liệu đoạn, mô tả, bình luận và Excel vẫn còn).

Ví dụ cron (chạy lúc 03:00 hằng ngày, chỉ sau khi đã kiểm tra dry-run). Cron chạy với `PATH` tối giản và không nạp `nvm`/`.bashrc`, nên `npm` (và `node`) thường **không tìm thấy**. Dùng đường dẫn tuyệt đối, lấy bằng `which node` và `which npm` trong shell đăng nhập (đường dẫn dưới đây chỉ là ví dụ):

```cron
0 3 * * * cd /srv/video-commentary && set -a && . ./.env && set +a && PATH=/home/app/.nvm/versions/node/v20.18.0/bin:$PATH /home/app/.nvm/versions/node/v20.18.0/bin/npm run cleanup -- --days 30 --yes >> /var/log/vc-cleanup.log 2>&1
```

Thêm thư mục chứa `node` vào `PATH` như trên vì `npm run` gọi `tsx`, mà `tsx` cần `node`. Kiểm tra cron đã chạy bằng cách xem `/var/log/vc-cleanup.log` sau lần chạy đầu.

Không cài cron này thì không có dọn dẹp tự động nào cả.

## Chạy bộ test với Postgres thật (còn nợ)

Mặc định `npm test` dùng pglite. Cần chạy một lần với Postgres thật (dùng database trống riêng, vì test xoá sạch mọi bảng):

```bash
TEST_DATABASE_URL=postgres://user:pass@localhost:5432/vc_test npm test
```

Khi `TEST_DATABASE_URL` được đặt, vitest chạy **từng file test một (tuần tự)** vì mọi file dùng chung một database và test xoá sạch các bảng trước mỗi test; chạy với pglite (mặc định) vẫn song song.

Việc này chưa được thực hiện. Hãy làm trước khi đưa vào dùng thật và ghi lại kết quả.

## Hướng dẫn nhanh cho admin

1. Đăng nhập (production) bằng email admin đã seed.
2. **Admin, API keys**: thêm một hoặc nhiều API key Gemini. Hệ thống xoay vòng giữa các key đang bật.
3. **Admin, Người dùng**: thêm email được phép và vai trò (admin hoặc user). Không thể xoá hoặc hạ quyền admin cuối cùng.
4. **Admin, Cài đặt**: số phương án bình luận (3 đến 5), số giây hiện số khi burn-in, ngưỡng phát hiện cắt cảnh, model Gemini; và chỉnh hai prompt (describe, comment). Prompt được lưu theo phiên bản.
5. **Admin, Usage / Logs**: xem lượng dùng token theo key và nhật ký hoạt động (log chỉ ghi số liệu, không ghi nội dung bình luận).

Quy trình của người dùng: tạo dự án, upload video, kiểm tra và chỉnh các đoạn (gộp, tách, đổi điểm bắt đầu), mô tả, bình luận 3 ngôn ngữ, chọn phương án, xuất Excel (chế độ raw: render video có số).

## Xử lý sự cố

- **Job kẹt ở trạng thái `running` sau khi tiến trình bị chết**: worker tự dọn. Khi khởi động, worker đánh dấu `failed` (lỗi "worker restarted") các job `running` có heartbeat cũ hơn 15 giây; trong lúc chạy, cứ 30 giây worker quét lại và đánh dấu `failed` các job có heartbeat cũ hơn 60 giây. Cùng lúc đó trạng thái dự án được đưa về trạng thái có thể thử lại: `describing` thành `ready_for_edit`, `commenting` thành `described`, `processing` (proxy) và `ready_for_cuts` (phát hiện cắt cảnh) thành `failed`. Sau đó chạy lại bước đó trên giao diện.
- **Chỉ chạy MỘT worker.** Ngưỡng 15 giây lúc khởi động chỉ an toàn vì chỉ có một tiến trình worker: khi nó khởi động, không ai khác đang chạy job. Nếu chạy hai worker trở lên, phải đặt `WORKER_BOOT_SWEEP=off` cho mọi worker (khi đó lúc khởi động cũng dùng ngưỡng 60 giây), nếu không worker mới khởi động sẽ đánh dấu `failed` job mà worker kia đang chạy.
- **Worker báo "Database tables are missing"**: chưa chạy `npm run db:migrate`.
- **Mã 409 thường gặp**: `JOB_ACTIVE` (đã có job cùng loại đang chạy), `NO_SEGMENTS`, `NO_PROXY` (proxy chưa xong), `NO_DESCRIPTIONS`, `DESCRIBING` / `COMMENTING` (đang sinh nội dung, thử lại sau), `STALE` (đoạn đã thay đổi, tải lại trang), `CONFIRM_REQUIRED`, `INCOMPLETE` (xuất Excel khi còn đoạn chưa chọn phương án; phản hồi liệt kê số đoạn thiếu), `LAST_ADMIN`, `EMAIL_EXISTS`.
- **Đăng nhập Google báo `redirect_uri_mismatch`**: URI trong Google Console phải khớp chính xác `<APP_URL>/api/auth/callback`.
- **Đăng nhập luôn quay về trang login**: kiểm tra `MODE` đã đặt lúc build và lúc chạy, và email có trong danh sách người dùng.
- **Mã 415 `UNSUPPORTED_MEDIA_TYPE` / 403 `BAD_ORIGIN`**: chống CSRF. Mọi API thay đổi dữ liệu chỉ nhận `Content-Type: application/json` (upload video: `application/octet-stream` hoặc header `X-Requested-With: fetch`), và từ chối request có header `Origin` khác host của request hoặc khác `APP_URL`. Nếu đặt sau reverse proxy, hãy giữ nguyên header `Host` hoặc đặt `APP_URL` đúng origin công khai.
- **Burn-in lỗi filter `ass`**: ffmpeg không có libass; cài bản ffmpeg khác và đặt `FFMPEG_PATH`.

## Hạn chế đã biết

- Transport Gemini thật chưa từng được gọi trực tiếp (chỉ test với giả lập).
- **Chi phí Gemini**: bước bình luận gửi **toàn bộ video proxy** một lần cho mỗi lô 5 đoạn, cộng thêm một lần gọi lại (cũng kèm toàn bộ video) cho mỗi lô có đoạn không đạt yêu cầu. Video dài với nhiều đoạn sẽ tốn nhiều token đầu vào. Bước mô tả và bước nhận số (chế độ đã đánh số) cũng gửi toàn bộ proxy.
- **Gemini chỉ xem bản proxy** (tối đa 720p, nén lại), không xem video gốc. Chi tiết nhỏ (chữ nhỏ trên màn hình, số đánh sẵn nhỏ) có thể khó đọc hơn so với bản gốc.
- Mỗi lệnh gọi Gemini có giới hạn thời gian (sinh nội dung 10 phút, upload kèm chờ xử lý 20 phút; quá hạn thì thử lại trong ngân sách của pool), tạo proxy bằng ffmpeg giới hạn 60 phút (quá hạn thì ffmpeg bị kill và job báo lỗi).
- Một worker xử lý job tuần tự, từng job một. Video dài hoặc nhiều người dùng đồng thời sẽ xếp hàng.
- Trạng thái xoay vòng key (LRU) nằm trong bộ nhớ của từng tiến trình; khởi động lại thì mất thứ tự, và nếu chạy nhiều tiến trình thì mỗi tiến trình có thứ tự riêng.
- Cache file của Gemini pool nằm trong bộ nhớ; sau khi khởi động lại, video được upload lại lên Gemini.
- Không có dọn dẹp tự động nếu bạn không cài cron ở trên.
- Chưa có kiểm chứng với Postgres thật, trình duyệt thật, Google login thật (xem "Trạng thái kiểm chứng").
