/**
 * 标签共享存储（照片/录像两个页签共用同一份标签数据）
 * 模块级单例：所有调用方共享 state
 */
import { reactive } from 'vue';
import { api } from './api';

const state = reactive({
  tags: [],
  loading: false,
  loaded: false,
  error: '',
});

export const TAG_COLORS = ['#00d4ff', '#7b61ff', '#00c853', '#f7ba2a', '#ff6ec7', '#ff5252', '#4caf50', '#ff9800'];

export function useTags() {
  async function load(force = false) {
    if (state.loading || (state.loaded && !force)) return;
    state.loading = true;
    state.error = '';
    try {
      state.tags = await api.tags();
      state.loaded = true;
    } catch (e) {
      state.error = e.response?.data?.error || e.message || '加载标签失败';
      console.error('[useTags] 加载标签失败:', e);
    } finally {
      state.loading = false;
    }
  }

  async function create(name, color) {
    const tag = await api.createTag(name, color);
    state.tags.push({ ...tag, photoCount: 0, videoCount: 0 });
    return tag;
  }

  async function remove(id) {
    await api.deleteTag(id);
    state.tags = state.tags.filter((t) => t.id !== id);
  }

  /** 按 id 集取标签对象 */
  function byIds(ids) {
    return state.tags.filter((t) => ids.includes(t.id));
  }

  return { state, load, create, remove, byIds };
}
