# 逐光 · 地球夜景素材

`web/public/earth-lights.webp` 取自 NASA Earth Observatory 的 [Black Marble 2016 全球夜景彩色图](https://science.nasa.gov/earth/earth-observatory/earth-at-night/maps/)。观测来自 Suomi NPP 卫星的 VIIRS 仪器，科学数据由 Miguel Román（NASA Goddard Space Flight Center）提供，原图由 Joshua Stevens 处理。[NASA 制作人员及数据说明](https://science.nasa.gov/svs/black-marble-2016/)

本项目从 [3 公里分辨率的原始 JPEG](https://assets.science.nasa.gov/content/dam/science/esd/eo/images/imagerecords/144000/144898/BlackMarble_2016_3km.jpg) 中提取赤道至北纬约 56.25° 的亮度场，缩放为 8192 × 1280 像素。渲染时为灯光着色并添加光晕和细小光点。画面经过艺术处理，不能用于判断当前城市照明状况。

`web/public/earth-clouds.webp` 是本项目用多尺度噪声和旋涡函数生成的云层密度场。云层和地表按各自的半径与角速度投影，大气辉光由程序计算。所有纹理随应用分发，浏览器无需连接 NASA。

[NASA Earth Science 的图像再利用说明](https://science.nasa.gov/earth/faq/)允许重新发布和使用其未另行标注版权的图像。上述 NASA 原图未另列版权。NASA 未参与本项目，也未为其背书。
