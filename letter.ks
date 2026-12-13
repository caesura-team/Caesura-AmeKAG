*start
[ch name="澪" text="你又读档了，对吧？"]
[p]
[ch name="澪" text="上一次，你撕掉了这封信。"]
[p]
[ch text="可这是我第一次打开游戏。"]
[p]
[select]
[sel target=*post text="投进信箱"]
[sel target=*tear text="撕掉这封信"]
[sel target=*keep text="把信留在身边"]
[sel target=*stay text="陪她等下一班车"]
[endselect]

*post
[ch text="信刚落进邮筒，背后就传来她的声音。"]
[p]
[ch name="澪" text="你又读档了，对吧？"]
[p]
[jump *end]

*tear
[ch text="碎纸间掉出一张车票。背面写着，别再替我道别了。"]
[p]
[jump *end]

*keep
[ch text="很多年后，我拆开那封信。里面是两张并排的车票。"]
[p]
[jump *end]

*stay
[ch name="我" text="我陪你等下一班车。"]
[p]
[ch name="澪" text="可下一班，是明天早上哦。"]
[p]
[ch name="我" text="那就一起等到天亮。"]
[p]
[jump *end]

*end
[s]
