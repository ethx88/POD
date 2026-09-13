const token = document.body.dataset.publicToken;
const form = document.querySelector('#customize-form');
const fields = document.querySelector('#slot-fields');
const errorBox = document.querySelector('#form-error');
const successBox = document.querySelector('#success-message');
const preview = document.querySelector('#preview-image');
const emptyPreview = document.querySelector('.empty-preview');
let template;
let revision = 0;
let attemptId = '';

function fieldFor(slot) {
  const container = document.createElement('div');
  container.className = 'field';
  const head = document.createElement('div');
  head.className = 'field-head';
  const label = document.createElement('label');
  const input = document.createElement('input');
  input.id = `slot-${slot.id}`;
  input.name = slot.id;
  input.required = slot.required;
  label.htmlFor = input.id;
  label.textContent = `${slot.label}${slot.required ? ' *' : ''}`;
  head.append(label);

  if (slot.type === 'text') {
    input.type = 'text';
    input.maxLength = slot.maxLength;
    input.placeholder = `Nhập ${slot.label.toLocaleLowerCase('vi')}`;
    const counter = document.createElement('span');
    counter.className = 'counter';
    counter.textContent = `0/${slot.maxLength}`;
    input.addEventListener('input', () => { counter.textContent = `${input.value.length}/${slot.maxLength}`; });
    head.append(counter);
    container.append(head, input);
  } else {
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/webp';
    const wrapper = document.createElement('label');
    wrapper.className = 'file-control';
    wrapper.htmlFor = input.id;
    const badge = document.createElement('span');
    badge.className = 'file-badge';
    badge.textContent = 'Ảnh';
    const fileName = document.createElement('span');
    fileName.className = 'file-name';
    fileName.textContent = 'Chọn ảnh PNG, JPEG hoặc WebP, tối đa 12 MB';
    input.addEventListener('change', () => { fileName.textContent = input.files?.[0]?.name || 'Chưa chọn ảnh'; });
    wrapper.append(input, badge, fileName);
    container.append(head, wrapper);
  }
  return container;
}

function fileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Không đọc được ảnh đã chọn.'));
    reader.readAsDataURL(file);
  });
}

form.addEventListener('input', () => {
  revision += 1;
  attemptId = '';
  preview.hidden = true;
  emptyPreview.hidden = false;
  successBox.hidden = true;
});

async function loadTemplate() {
  const response = await fetch(`/api/customize/template/${encodeURIComponent(token)}`);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Không tải được template.');
  template = data;
  document.title = `${data.title} | POD Studio`;
  document.querySelector('#product-title').textContent = `Tạo “${data.title}” của riêng bạn`;
  fields.replaceChildren(...data.slots.map(fieldFor));
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  errorBox.hidden = true;
  successBox.hidden = true;
  if (!form.reportValidity()) return;
  const submittedRevision = revision;
  attemptId ||= crypto.randomUUID();
  const submittedAttemptId = attemptId;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  button.textContent = 'Đang tạo bản xem trước…';
  try {
    const values = [];
    for (const slot of template.slots) {
      const input = document.querySelector(`#slot-${CSS.escape(slot.id)}`);
      if (slot.type === 'text') {
        if (input.value.trim()) values.push({ slotId: slot.id, value: input.value });
      } else if (input.files[0]) {
        if (input.files[0].size > 12 * 1024 * 1024) throw new Error(`${slot.label} phải nhỏ hơn 12 MB.`);
        values.push({ slotId: slot.id, dataUrl: await fileAsDataUrl(input.files[0]) });
      }
    }
    const response = await fetch('/api/customize/snapshots', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, values, attemptId: submittedAttemptId }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Không tạo được bản xem trước.');
    if (submittedRevision !== revision) throw new Error('Nội dung đã thay đổi trong lúc lưu. Vui lòng tạo lại bản xem trước mới.');
    preview.src = result.previewUrl;
    preview.hidden = false;
    emptyPreview.hidden = true;
    successBox.textContent = 'Đã lưu bản tùy chỉnh. Đây là bản xem trước, không tạo đơn Shopify.';
    successBox.hidden = false;
    attemptId = '';
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  } finally {
    button.disabled = false;
    button.textContent = 'Tạo lại bản xem trước';
  }
});

loadTemplate().catch(error => {
  errorBox.textContent = error.message;
  errorBox.hidden = false;
  form.querySelector('button').disabled = true;
});
