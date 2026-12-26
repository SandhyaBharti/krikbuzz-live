export default {
  get(url) {
    return new Promise((resolve, reject) => {
      window.chatHarness.requests.push({
        url,
        resolve: data => resolve({ data }),
        reject: () => reject(new Error('Fixture request failed'))
      });
    });
  }
};
