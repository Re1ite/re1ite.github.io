const NAME = 're1ite-lexistory-v1';

export function openStorage() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('progress');
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('学习数据库正在被另一标签页使用。'));
    request.onsuccess = () => {
      const db = request.result;
      let revision = 0;
      let queue = Promise.resolve();
      resolve({
        load() {
          return new Promise((done, fail) => {
            const read = db.transaction('progress').objectStore('progress').get('snapshot');
            read.onerror = () => fail(read.error);
            read.onsuccess = () => {
              revision = read.result?.revision ?? 0;
              done(read.result?.state ?? null);
            };
          });
        },
        save(state) {
          const snapshot = structuredClone(state);
          const write = queue.then(() => new Promise((done, fail) => {
            const tx = db.transaction('progress', 'readwrite');
            const progress = tx.objectStore('progress');
            const read = progress.get('snapshot');
            let conflict = false;
            read.onsuccess = () => {
              if ((read.result?.revision ?? 0) !== revision) {
                conflict = true;
                tx.abort();
                return;
              }
              progress.put({ revision: revision + 1, state: snapshot }, 'snapshot');
            };
            tx.oncomplete = () => { revision++; done(); };
            tx.onabort = () => fail(conflict ? new Error('另一个标签页更新了进度。请先导出本页进度，再刷新。') : tx.error);
          }));
          queue = write.catch(() => {});
          return write;
        },
      });
    };
  });
}
