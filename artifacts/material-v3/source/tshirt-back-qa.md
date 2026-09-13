# T-shirt back native-alpha QA

Kết luận: PASS cho thử compiler. Ảnh native RGBA vuông 1254 x 1254, chỉ có một T-shirt back hoàn chỉnh với cổ sau cao, tỷ lệ cân đối, nếp nhẹ và margin rõ trên cả bốn cạnh.

Composite xám và tối ở 887 không cho thấy white matte, fringe, cast shadow, hole hoặc mảnh rời. Tại alpha >= 16, silhouette là đúng một connected component và không có hole. Background được probe ở góc, phía trên và ngoài thân đều RGBA `0,0,0,0`; thân và tay áo được probe ở alpha 253.

Pixel RGB trắng bán trong suốt chỉ có alpha tối đa 5, nên không có white matte alpha trung bình hoặc cao. Số liệu đầy đủ ở `tshirt-back-qa-report.json`.

Evidence: `tshirt-back-{gray,dark}-887.png`.
