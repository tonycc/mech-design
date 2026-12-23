-- 初始清单只写入一次，之后以页面上的修改为准。官方库能否使用尚未确认（P1-16），一律待确认
INSERT INTO "data_sources" ("name", "kind", "region", "url", "uses", "method", "interval_seconds", "retries", "state") VALUES
	('Google Patents', 'patent', '各国', 'https://patents.google.com', '["fetch"]', 'by_number', 5, 3, 'enabled'),
	('国家知识产权局', 'patent', '中国', 'https://pss-system.cponline.cnipa.gov.cn', '["search", "check", "register"]', 'import_list', NULL, NULL, 'to_confirm'),
	('美国专利商标局', 'patent', '美国', 'https://ppubs.uspto.gov', '["search", "check", "register"]', 'import_list', NULL, NULL, 'to_confirm'),
	('J-PlatPat', 'patent', '日本', 'https://www.j-platpat.inpit.go.jp', '["search", "check", "register"]', 'import_list', NULL, NULL, 'to_confirm'),
	('KIPRIS', 'patent', '韩国', 'https://www.kipris.or.kr', '["search", "check", "register"]', 'import_list', NULL, NULL, 'to_confirm'),
	('台湾智慧财产局', 'patent', '台湾', 'https://tiponet.tipo.gov.tw', '["search", "check", "register"]', 'import_list', NULL, NULL, 'to_confirm'),
	('Espacenet', 'patent', '欧洲', 'https://worldwide.espacenet.com', '["search", "check"]', 'import_list', NULL, NULL, 'to_confirm'),
	('论文、标准与手册', 'paper', '', '', '["check"]', 'upload', NULL, NULL, 'enabled'),
	('厂商资料与爆炸图', 'vendor', '', '', '["check"]', 'link_only', NULL, NULL, 'enabled');
