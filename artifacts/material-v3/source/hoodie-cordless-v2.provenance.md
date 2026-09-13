# Hoodie Cordless V2 Provenance

Built-in `image_gen`, brand-new generation without reference images or mask repair. The diptych attempts were rejected during source QA because low-alpha fringe entered the required safe zones. The accepted deliverables are the original, byte-identical single-view RGBA outputs:

- `hoodie-cordless-v2-front.png`, source `exec-a9b04f99-653a-423a-b317-15cbafa1ce7c.png`, SHA-256 `2cd2337bd7b1476df9d312cde27b9f95743926c3eadf5b75fb2ecb8b755feea7`
- `hoodie-cordless-v2-back.png`, source `exec-a96737b9-f0ad-4abf-be85-d628f57a07fd.png`, SHA-256 `c0e92dad3bef87df26e906976a7baee37b96248cf9af9192c68e642326d5cf91`

Both are 1254x1254 RGBA. The full outer border is alpha 0. At alpha threshold 128, front margins are 187/177/187/208 px and back margins are 187/231/186/233 px (left/top/right/bottom), all above 12%. Both views are complete and cordless. Native low-alpha fringe extends farther than the visible silhouette but does not touch the canvas border; it remains unmodified for coverage-preserving compilation.
