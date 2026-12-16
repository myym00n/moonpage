package local.verbtrainer.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

public class HubActivity extends Activity {
    private String theme;
    private int ink;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        renderMenu();
    }

    @Override protected void onResume() {
        super.onResume();
        if (!ThemePreference.current(this).equals(theme)) renderMenu();
    }

    private void renderMenu() {
        theme = ThemePreference.current(this);
        ink = ThemePreference.isLight(theme) ? Color.rgb(20, 20, 20) : Color.WHITE;
        ThemePreference.applyBars(this, theme);

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(ThemePreference.background(theme));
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
        int selected = "moon".equals(theme) ? 2 : "ink".equals(theme) ? 1 : 0;
        addModule(sections, "Тема", ThemePreference.LABELS[selected], Color.rgb(225, 215, 252), () ->
            new AlertDialog.Builder(this, ThemePreference.isLight(theme)
                ? android.R.style.Theme_Material_Light_Dialog_Alert : android.R.style.Theme_Material_Dialog_Alert)
                .setTitle("Тема Moonpage")
                .setSingleChoiceItems(ThemePreference.LABELS, selected, (dialog, index) -> {
                    ThemePreference.save(this, ThemePreference.OPTIONS[index]);
                    dialog.dismiss();
                    renderMenu();
                })
                .setNegativeButton("Закрыть", null)
                .show());
        addModule(sections, "Неправильные глаголы", "Тренируйте три формы и предложения", Color.rgb(231, 242, 222),
            () -> startActivity(new Intent(this, MainActivity.class)));
        addModule(sections, "Слова Kindle", "Повторяйте слова и фразы из книг", Color.rgb(249, 238, 215),
            () -> openKindle());
        addModule(sections, "Блокнот Kindle", "Выделения, заметки и закладки", Color.rgb(237, 232, 249),
            () -> openModule("notebook"));
        setContentView(scroll);
    }

    private void openKindle() {
        openModule("kindle");
    }

    private void openModule(String name) {
        startActivity(new Intent(this, MainActivity.class).putExtra("module", name));
    }

    private void addModule(LinearLayout sections, String name, String description, int background, Runnable action) {
        LinearLayout module = new LinearLayout(this);
        module.setOrientation(LinearLayout.VERTICAL);
        module.setPadding(dp(17), dp(14), dp(17), dp(14));
        GradientDrawable shape = new GradientDrawable();
        shape.setColor("moon".equals(theme) ? background : ThemePreference.isLight(theme) ? Color.WHITE : Color.rgb(17, 17, 17));
        if (!"moon".equals(theme)) {
            shape.setStroke(dp(1), ThemePreference.isLight(theme) ? Color.rgb(160, 160, 160) : Color.rgb(118, 118, 118));
        }
        shape.setCornerRadius(dp(15));
        module.setBackground(shape);
        module.setFocusable(true);
        module.setContentDescription(name + ". " + description);
        module.setOnClickListener(view -> action.run());
        TextView heading = label(name, 19, true);
        if ("moon".equals(theme)) heading.setTextColor(Color.rgb(27, 21, 43));
        heading.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        module.addView(heading);
        TextView detail = label(description, 15, false);
        if ("moon".equals(theme)) detail.setTextColor(Color.rgb(42, 34, 60));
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
        label.setTextColor(ink);
        if (bold) label.setTypeface(null, Typeface.BOLD);
        return label;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
