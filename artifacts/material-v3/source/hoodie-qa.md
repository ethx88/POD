# Hoodie native-alpha QA

Kết luận: PASS cho thử compiler. Ảnh đúng 1774 x 887, chia thành hai panel 887 x 887 với front trái và back phải. Hai áo đầy đủ, không chạm biên nhìn thấy hoặc đường chia giữa. Front có hood, hai drawstring và kangaroo pocket hợp lý; back là góc nhìn sau đúng với hood phía sau và thân trơn.

Trên composite xám và tối ở 887, không thấy white matte, fringe, detached pixel hoặc hole. Ở alpha >= 16, mỗi view là đúng một connected component và không có hole. Pixel RGB trắng bán trong suốt chỉ có alpha tối đa 4 ở front và 6 ở back, nên không có white matte alpha trung bình hoặc cao.

Số liệu đầy đủ ở `hoodie-qa-report.json`. Evidence: `hoodie-{front,back}-{gray,dark}-887.png`.
