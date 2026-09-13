# Sweatshirt native-alpha QA

Kết luận: PASS cho thử compiler. Ảnh đúng 1774 x 887, chia thành hai panel 887 x 887 với front trái và back phải. Hai áo đầy đủ, không chạm biên nhìn thấy hoặc đường chia giữa. Hình dáng front/back nhất quán, không có chữ, props, nền sàn hay cast shadow.

Trên composite xám và tối ở 887, không thấy white matte, fringe hoặc hole. Ở alpha >= 16, mỗi view có một silhouette chính và một cụm antialiasing rất nhỏ nằm sát mép khe tay trái: front 4 pixel, alpha tối đa 17; back 7 pixel, alpha tối đa 19. Crop 10x xác nhận chúng bám vào chuyển tiếp alpha của mép vải, không phải vật thể trôi nổi và không nhìn thấy ở output 887.

Pixel RGB trắng bán trong suốt chỉ có alpha tối đa 8 ở front và 5 ở back. Không có white matte alpha trung bình hoặc cao. Số liệu đầy đủ ở `sweatshirt-qa-report.json`.

Evidence: `sweatshirt-{front,back}-{gray,dark}-887.png` và `sweatshirt-{front,back}-left-gap-{dark,alpha}-10x.png`.
