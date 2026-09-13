# Mug native-alpha and visual QA

Kết luận alpha: PASS. Kết luận mỹ thuật: FAIL so với mục tiêu commercial product photography. Không khuyến nghị promote candidate này nếu mục tiêu là cải thiện cảm giác CG của bản Blender.

Ảnh native RGBA đúng 1774 x 887, gồm hai panel 887 x 887. Front có quai phải, back có quai trái; hai cốc đồng nhất về chiều cao, tỷ lệ và góc máy. Toàn bộ cốc có margin với biên ngoài và divider.

Tại alpha >= 16, mỗi view có đúng một connected component, không detached pixel và đúng một lỗ quai lớn. Lỗ quai front có 43.357 pixel và back có 43.360 pixel dưới ngưỡng này. Background, divider và tâm hai lỗ quai được probe là RGBA `0,0,0,0`; thân và lõi quai có alpha 253/254. Pixel RGB trắng bán trong suốt có alpha tối đa 3 ở cả hai view, nên không có white matte alpha trung bình hoặc cao. Composite xám/tối ở 887 cho thấy mép alpha sạch.

Vấn đề mỹ thuật nằm ở thân cốc: các dải phản xạ dọc có cạnh thẳng, rộng và lặp lại quá đều trên cả hai view. Chúng chia bề mặt trụ thành các mảng phẳng, làm cốc trông faceted và giống render CG. Quai và điểm nối tương đối mượt, nhưng highlight dọc trên thân vẫn trái với yêu cầu phản xạ men mềm và tự nhiên.

Số liệu đầy đủ ở `mug-native-qa-report.json`. Evidence: `mug-native-{front,back}-{gray,dark}-887.png`.
