package local.verbtrainer.app;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

public class HubActivity extends Activity {
    private final int pine = Color.rgb(23, 60, 52);
    private final int page = Color.rgb(246, 247, 241);

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(page);
        getWindow().setNavigationBarColor(page);
        int chrome = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) chrome |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        else getWindow().setNavigationBarColor(pine);
        getWindow().getDecorView().setSystemUiVisibility(chrome);

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(page);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setGravity(Gravity.CENTER_HORIZONTAL);
        content.setPadding(dp(20), dp(24), dp(20), dp(28));
        scroll.addView(content);
        LinearLayout sections = new LinearLayout(this);
        sections.setOrientation(LinearLayout.VERTICAL);
        int available = getResources().getDisplayMetrics().widthPixels - dp(40);
        content.addView(sections, new LinearLayout.LayoutParams(Math.min(available, dp(520)), -2));

        TextView title = label("Moonpage", 38, true);
        title.setPadding(0, 0, 0, dp(16));
        sections.addView(title);
        addModule(sections, "Графический планшет для PDF", "Рисуйте в PDF на компьютере", Color.rgb(229, 239, 251),
            () -> startActivity(new Intent(this, local.listpad.phone.MainActivity.class)));
        addModule(sections, "Неправильные глаголы", "Тренируйте три формы и предложения", Color.rgb(231, 242, 222),
            () -> startActivity(new Intent(this, MainActivity.class)));
        addModule(sections, "Слова Kindle", "Повторяйте слова и фразы из книг", Color.rgb(249, 238, 215),
            () -> openKindle(null));
        addModule(sections, "Блокнот Kindle", "Выделения, заметки и закладки", Color.rgb(237, 232, 249),
            () -> openModule("notebook"));
        addModule(sections, "Синхронизация", "Обмен прогрессом с компьютером", Color.rgb(222, 241, 238),
            () -> openModule("sync"));
        setContentView(scroll);
        if (state == null) handleLink(getIntent());
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleLink(intent);
    }

    private void handleLink(Intent intent) {
        Uri uri = intent.getData();
        if (Intent.ACTION_VIEW.equals(intent.getAction()) && uri != null && uri.isHierarchical()
                && "listpad-kindle".equals(uri.getScheme()) && "receive".equals(uri.getEncodedAuthority())) {
            String link = uri.getQueryParameter("from");
            if (link != null && link.length() <= 200) openKindle(link);
        }
    }

    private void openKindle(String link) {
        Intent intent = new Intent(this, MainActivity.class).putExtra("kindle", true);
        if (link != null) intent.putExtra("sharedLink", link);
        startActivity(intent);
    }

    private void openModule(String name) {
        startActivity(new Intent(this, MainActivity.class).putExtra("module", name));
    }

    private void addModule(LinearLayout sections, String name, String description, int background, Runnable action) {
        LinearLayout module = new LinearLayout(this);
        module.setOrientation(LinearLayout.VERTICAL);
        module.setPadding(dp(17), dp(14), dp(17), dp(14));
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(background);
        shape.setCornerRadius(dp(15));
        module.setBackground(shape);
        module.setFocusable(true);
        module.setContentDescription(name + ". " + description);
        module.setOnClickListener(view -> action.run());
        TextView heading = label(name, 19, true);
        heading.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        module.addView(heading);
        TextView detail = label(description, 15, false);
        detail.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        module.addView(detail);
        LinearLayout.LayoutParams layout = new LinearLayout.LayoutParams(-1, -2);
        layout.bottomMargin = dp(10);
        sections.addView(module, layout);
    }

    private TextView label(String text, int size, boolean bold) {
        TextView label = new TextView(this);
        label.setText(text);
        label.setTextSize(size);
        label.setTextColor(pine);
        if (bold) label.setTypeface(null, Typeface.BOLD);
        return label;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
