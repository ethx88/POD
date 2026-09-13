# Tote native-alpha QA

Kết luận: PASS cho thử compiler. Ảnh native RGBA đúng 1774 x 887, gồm hai panel 887 x 887 với front trái và back phải. Hai view đồng nhất về tỷ lệ, quai, thân và chất liệu; toàn bộ sản phẩm có margin rõ với biên ngoài và divider.

Composite xám và tối ở 887 không cho thấy white matte, fringe, cast shadow hoặc mảnh rời. Tại alpha >= 16, mỗi view có đúng một connected component và không có detached pixel. Mỗi view có đúng một vùng alpha rỗng lớn nằm trong vòng quai: front 43.064 pixel và back 42.483 pixel. Điểm giữa các lỗ, background ngoài và divider đều RGBA `0,0,0,0`.

Thân và lõi hai quai có alpha 253/254. Pixel RGB trắng bán trong suốt chỉ có alpha tối đa 2 ở front và 7 ở back, nên không có white matte alpha trung bình hoặc cao. Số liệu đầy đủ ở `tote-qa-report.json`.

Evidence: `tote-{front,back}-{gray,dark}-887.png`.
