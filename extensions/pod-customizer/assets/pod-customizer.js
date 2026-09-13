(() => {
  function fileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Không đọc được ảnh đã chọn.'));
      reader.readAsDataURL(file);
    });
  }

  function showMessage(root, text, error = false) {
    const message = root.querySelector('[data-pod-message]');
    message.textContent = text;
    message.dataset.error = String(error);
    message.hidden = false;
  }

  function buildField(slot, prefix) {
    const wrap = document.createElement('div');
    wrap.className = 'pod-customizer__field';
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.id = `${prefix}-${slot.id}`;
    input.dataset.slotId = slot.id;
    input.dataset.slotType = slot.type;
    input.required = slot.required;
    label.htmlFor = input.id;
    label.textContent = `${slot.label}${slot.required ? ' *' : ''}`;
    if (slot.type === 'text') {
      input.type = 'text';
      input.maxLength = slot.maxLength;
    } else {
      input.type = 'file';
      input.accept = 'image/png,image/jpeg,image/webp';
    }
    wrap.append(label, input);
    return wrap;
  }

  async function initialize(root) {
    if (root.dataset.initialized) return;
    root.dataset.initialized = 'true';
    const endpoint = root.dataset.apiEndpoint.replace(/\/$/, '');
    const token = root.dataset.publicToken;
    const save = root.querySelector('[data-pod-save]');
    const productForm = root.closest('section')?.querySelector('form[action*="/cart/add"]') || document.querySelector('form[action*="/cart/add"]');
    let hidden = productForm?.querySelector('input[name="properties[_pod_customization_token]"]');
    let revision = 0;
    if (productForm && !hidden) {
      hidden = document.createElement('input');
      hidden.type = 'hidden';
      hidden.name = 'properties[_pod_customization_token]';
      productForm.append(hidden);
    }
    save.disabled = true;
    root.addEventListener('input', () => {
      revision += 1;
      if (hidden) hidden.value = '';
      root.querySelector('[data-pod-preview]').hidden = true;
    });
    productForm?.addEventListener('submit', event => {
      if (!hidden?.value) {
        event.preventDefault();
        event.stopImmediatePropagation();
        showMessage(root, 'Vui lòng lưu tùy chỉnh trước khi thêm sản phẩm vào giỏ.', true);
        root.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, true);
    if (!endpoint || !token || (!endpoint.startsWith('https://') && !/^http:\/\/(127\.0\.0\.1|localhost)(?::|\/|$)/.test(endpoint))) {
      showMessage(root, 'Chủ shop chưa cấu hình HTTPS endpoint và public template token.', true);
      return;
    }
    let template;
    try {
      const response = await fetch(`${endpoint}/api/customize/template/${encodeURIComponent(token)}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Không tải được mẫu tùy chỉnh.');
      template = data;
      root.querySelector('[data-pod-fields]').replaceChildren(...data.slots.map(slot => buildField(slot, root.id || 'pod')));
      save.disabled = false;
    } catch (error) {
      save.disabled = true;
      showMessage(root, error.message, true);
      return;
    }

    save.addEventListener('click', async () => {
      if (hidden) hidden.value = '';
      const inputs = [...root.querySelectorAll('[data-slot-id]')];
      if (inputs.some(input => !input.reportValidity())) return;
      const submittedRevision = revision;
      save.disabled = true;
      save.textContent = 'Đang tạo bản xem trước…';
      try {
        const values = [];
        for (const input of inputs) {
          if (input.dataset.slotType === 'text' && input.value.trim()) values.push({ slotId: input.dataset.slotId, value: input.value });
          if (input.dataset.slotType === 'image' && input.files[0]) {
            if (input.files[0].size > 12 * 1024 * 1024) throw new Error('Ảnh tải lên phải nhỏ hơn 12 MB.');
            values.push({ slotId: input.dataset.slotId, dataUrl: await fileAsDataUrl(input.files[0]) });
          }
        }
        const response = await fetch(`${endpoint}/api/customize/snapshots`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, values }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Không lưu được bản tùy chỉnh.');
        if (submittedRevision !== revision) throw new Error('Nội dung đã thay đổi trong lúc lưu. Vui lòng lưu lại tùy chỉnh mới.');
        if (!hidden) throw new Error('Không tìm thấy product form Shopify để gắn bản tùy chỉnh.');
        hidden.value = result.customizationToken;
        const previewWrap = root.querySelector('[data-pod-preview]');
        root.querySelector('[data-pod-preview-image]').src = result.previewUrl;
        previewWrap.hidden = false;
        showMessage(root, 'Đã lưu tùy chỉnh. Bạn có thể dùng nút thêm vào giỏ hàng của cửa hàng.');
      } catch (error) {
        showMessage(root, error.message, true);
      } finally {
        save.disabled = false;
        save.textContent = 'Lưu lại tùy chỉnh';
      }
    });
  }

  function boot(scope = document) {
    scope.querySelectorAll('[data-pod-customizer]').forEach(initialize);
  }
  document.addEventListener('DOMContentLoaded', () => boot());
  document.addEventListener('shopify:section:load', event => boot(event.target));
})();
